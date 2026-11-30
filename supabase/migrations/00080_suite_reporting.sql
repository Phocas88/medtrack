begin;

-- Reports use the caller's table permissions and RLS. Tenant selection always comes
-- from the active session, including for an isolated or expired demo workspace.
create function public.suite_report_tenant(p_product text) returns uuid
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare tid uuid := public.get_tenant_id();
begin
  if tid is null or not public.suite_has_access(p_product) then
    raise exception 'An active % add-on is required', p_product using errcode='42501';
  end if;
  return tid;
end $$;

create index suite_order_activity on public.sales_orders(tenant_id,created_at desc);
create index suite_shipment_activity on public.shipments(tenant_id,shipped_at desc);
create index suite_pos_activity on public.pos_sales(tenant_id,created_at desc);
create index suite_pos_order on public.pos_sales(tenant_id,order_id);

-- Keep existing saved dashboards valid while adding the new report metrics.
alter table public.analytics_dashboards drop constraint analytics_dashboards_metrics_check;
alter table public.analytics_dashboards add constraint analytics_dashboards_metrics_check
  check (cardinality(metrics) between 1 and 40 and metrics <@ array[
    'late_purchase_orders','overdue_counts','aging_orders','carrier_exceptions','units_in_stock','active_products',
    'inventory_value','restricted_units','low_stock_skus','stockout_skus','expiring_units','committed_units',
    'orders_received','orders_shipped','units_shipped','order_value','shipments_posted','shipment_hours',
    'open_orders','open_order_units','fill_rate','shipped_on_time','purchase_order_value','purchase_orders_open',
    'units_on_order','units_received','receiving_damaged','purchase_approvals','counts_approved','count_accuracy',
    'count_variance_units','open_tasks','tasks_completed','task_minutes','aging_putaway','open_picks','awaiting_review'
  ]);

create function public.suite_analytics_report(p_days integer default 30,p_location uuid default null) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare
  tid uuid := public.suite_report_tenant('analytics');
  zone text;
  currency text;
  today date;
  first_day date;
  previous_day date;
  previous_start timestamptz;
  result jsonb;
begin
  if p_days is null or p_days not in (7,30,90) then raise exception 'Choose 7, 30, or 90 days'; end if;
  if p_location is not null and not exists (
    select 1 from locations w where w.tenant_id=tid and w.id=p_location and w.is_active
  ) then raise exception 'Choose an active warehouse'; end if;

  select coalesce(z.name,'UTC'),case when upper(t.settings->>'currency') ~ '^[A-Z]{3}$'
    then upper(t.settings->>'currency') else 'USD' end into zone,currency
  from tenants t left join pg_timezone_names z on z.name=t.settings->>'timezone' where t.id=tid;
  today := (now() at time zone zone)::date;
  first_day := today-p_days+1;
  previous_day := first_day-p_days;
  previous_start := previous_day::timestamp at time zone zone;

  with warehouse as materialized (
    select w.* from public.warehouse_operations_comparison() w
  ), stock as materialized (
    select l.id,l.product_id,l.location_id,l.quantity_on_hand,l.expiration_date,l.cost_at_receipt,
      (p.is_archived or l.status<>'active' or coalesce(l.expiration_date<today,false)
       or exists(select 1 from quarantine_holds h
         where h.tenant_id=tid and h.lot_id=l.id and h.status in ('held','rejected'))) restricted
    from lots l join products p on p.id=l.product_id and p.tenant_id=tid
    where l.tenant_id=tid and l.quantity_on_hand>0
  ), bin_units as (
    select i.lot_id,b.location_id,sum(i.quantity) units from stock s
    join bin_inventory i on i.lot_id=s.id and i.tenant_id=tid and i.product_id=s.product_id
    join bins b on b.id=i.bin_id and b.tenant_id=tid
    where p_location is not null and i.quantity>0
    group by i.lot_id,b.location_id
  ), bin_splits as (
    select b.*,sum(b.units) over(partition by b.lot_id) all_units from bin_units b
  ), bin_totals as (
    select b.lot_id,max(b.all_units) units from bin_splits b group by b.lot_id
  ), scoped_stock as (
    select s.*, s.quantity_on_hand::bigint units from stock s where p_location is null
    union all
    select s.*, b.units from stock s join bin_splits b on b.lot_id=s.id
    where b.location_id=p_location and b.all_units<=s.quantity_on_hand
    union all
    select s.*, (s.quantity_on_hand-coalesce(b.units,0))::bigint
    from stock s left join bin_totals b on b.lot_id=s.id
    where s.location_id=p_location and s.quantity_on_hand>coalesce(b.units,0)
  ), sku_stock as (
    select s.product_id,sum(s.units) on_hand,
      coalesce(sum(s.units) filter (where not s.restricted),0) usable,
      sum(s.units*coalesce(s.cost_at_receipt,0)) value,
      coalesce(sum(s.units) filter (where not s.restricted and s.expiration_date between today and today+30),0) expiring,
      coalesce(sum(s.units) filter (where s.restricted),0) restricted
    from scoped_stock s group by s.product_id
  ), inventory as materialized (
    select p.id,p.sku,p.name,coalesce(p.reorder_point,p.low_stock_threshold,0) threshold,
      coalesce(s.on_hand,0) on_hand,coalesce(s.usable,0) usable,coalesce(s.value,0) value,
      coalesce(s.expiring,0) expiring,coalesce(s.restricted,0) restricted,
      case when coalesce(s.usable,0)=0 then 'out'
        when s.usable<=coalesce(p.reorder_point,p.low_stock_threshold,0) then 'low'
        when s.expiring>0 then 'expiring' when s.restricted>0 then 'restricted' else 'healthy' end state
    from products p left join sku_stock s on s.product_id=p.id
    where p.tenant_id=tid and not p.is_archived and (p_location is null or s.product_id is not null or exists(
      select 1 from lots l where l.tenant_id=tid and l.product_id=p.id and l.location_id=p_location))
  ), sales as materialized (
    select o.id,o.order_number,o.customer_id,o.status,o.created_at,o.ship_date,o.delivery_status,
      (o.created_at at time zone zone)::date as day,
      coalesce(l.value,0) value,coalesce(l.ordered,0) ordered,coalesce(l.remaining,0) remaining
    from sales_orders o left join lateral (
      select sum(s.quantity_ordered*s.unit_price) value,sum(s.quantity_ordered) ordered,
        sum(greatest(0,s.quantity_ordered-s.quantity_shipped)) remaining
      from sales_order_lines s where s.tenant_id=tid and s.order_id=o.id
    ) l on true
    where o.tenant_id=tid and (o.created_at>=previous_start or o.status in ('confirmed','picking')
      or (o.status='shipped' and o.ship_date>=previous_day))
  ), posted as materialized (
    select s.id,s.order_id,(s.shipped_at at time zone zone)::date as day,s.shipped_at,
      (extract(epoch from s.shipped_at-o.created_at)/3600) hours_to_ship,coalesce(l.units,0) units
    from shipments s join sales_orders o on o.id=s.order_id and o.tenant_id=tid
    left join lateral (select sum(i.quantity) units from shipment_lines i
      where i.tenant_id=tid and i.shipment_id=s.id) l on true
    where s.tenant_id=tid and s.shipped_at>=previous_start
  ), first_ship as (
    select p.order_id,min(p.hours_to_ship) hours,min(p.day) as day from posted p
    where p.hours_to_ship>=0 and not exists (
      select 1 from shipments s where s.tenant_id=tid and s.order_id=p.order_id and s.shipped_at<previous_start
    )
    group by p.order_id
  ), purchases as materialized (
    select p.id,p.po_number,p.status,p.order_date,p.expected_date,p.total_amount,p.supplier_id,
      coalesce(l.remaining,0) remaining
    from purchase_orders p left join lateral (
      select sum(greatest(0,l.quantity_ordered-coalesce(l.quantity_received,0))) remaining
      from po_lines l where l.tenant_id=tid and l.po_id=p.id
    ) l on true
    where p.tenant_id=tid and (p_location is null or p.location_id=p_location)
      and (p.order_date>=previous_day or p.status in ('pending_approval','approved','sent','partial'))
  ), movement as materialized (
    select (m.created_at at time zone zone)::date as day,sum(m.quantity) units
    from stock_movements m left join lots l on l.id=m.lot_id and l.tenant_id=tid
    where m.tenant_id=tid and m.movement_type='receive' and m.quantity>0 and m.created_at>=previous_start
      and (p_location is null or coalesce(m.report_location_id::text,m.metadata->>'location_id',l.location_id::text)=p_location::text)
    group by 1
  ), damaged as (
    select (d.created_at at time zone zone)::date as day,sum(d.damaged_quantity) units
    from po_receiving_discrepancies d join purchase_orders p on p.id=d.po_id and p.tenant_id=tid
    where d.tenant_id=tid and d.created_at>=previous_start and (p_location is null or p.location_id=p_location)
    group by 1
  ), counts as materialized (
    select c.id,c.count_number,c.planned_date,c.status,(c.approved_at at time zone zone)::date as day,
      coalesce(l.checked,0) checked,coalesce(l.matched,0) matched,coalesce(l.variance,0) variance
    from cycle_counts c left join lateral (
      select count(*) filter(where i.counted_quantity is not null) checked,
        count(*) filter(where i.counted_quantity=i.system_quantity) matched,
        sum(abs(i.counted_quantity::bigint-i.system_quantity)) variance
      from cycle_count_lines i where i.tenant_id=tid and i.count_id=c.id
    ) l on true
    where c.tenant_id=tid and (p_location is null or c.location_id=p_location)
      and (c.approved_at>=previous_start or c.status in ('planned','in_progress','pending_review'))
  ), tasks as materialized (
    select t.id,t.title,t.task_type,t.status,t.priority,t.created_at,(t.completed_at at time zone zone)::date as day,
      case when t.completed_at>=t.started_at then extract(epoch from t.completed_at-t.started_at)/60 end minutes
    from scan_tasks t where t.tenant_id=tid and (p_location is null or t.location_id=p_location)
      and (t.completed_at>=previous_start or t.status in ('pending','assigned','in_progress'))
  ), windows as (
    select 'current' name,first_day start_date,today end_date
    union all select 'previous',previous_day,first_day-1
  ), period_metrics as (
    select w.name,jsonb_build_object(
      'orders_received',(select count(*) from sales s where s.day between w.start_date and w.end_date and s.status not in ('draft','cancelled')),
      'orders_shipped',(select count(*) from sales s where s.ship_date between w.start_date and w.end_date and s.status='shipped'),
      'units_shipped',(select coalesce(sum(s.units),0) from posted s where s.day between w.start_date and w.end_date),
      'order_value',(select coalesce(sum(s.value),0) from sales s where s.day between w.start_date and w.end_date and s.status not in ('draft','cancelled')),
      'shipments_posted',(select count(*) from posted s where s.day between w.start_date and w.end_date),
      'shipment_hours',(select round(avg(s.hours),1) from first_ship s where s.day between w.start_date and w.end_date),
      'fill_rate',(select round(100*sum(s.ordered-s.remaining)::numeric/nullif(sum(s.ordered),0),1)
        from sales s where s.day between w.start_date and w.end_date and s.status not in ('draft','cancelled','externally_fulfilled')),
      'shipped_on_time',(select round(100*count(*) filter(where s.ship_date<=s.day+2)::numeric/nullif(count(*),0),1)
        from sales s where s.ship_date between w.start_date and w.end_date and s.status='shipped' and s.ship_date>=s.day),
      'purchase_order_value',(select coalesce(sum(p.total_amount),0) from purchases p
        where p.order_date between w.start_date and w.end_date and p.status not in ('draft','cancelled','pending_approval')),
      'units_received',(select coalesce(sum(m.units),0) from movement m where m.day between w.start_date and w.end_date),
      'receiving_damaged',(select coalesce(sum(d.units),0) from damaged d where d.day between w.start_date and w.end_date),
      'counts_approved',(select count(*) from counts c where c.day between w.start_date and w.end_date and c.status='approved'),
      'count_accuracy',(select round(100*sum(c.matched)::numeric/nullif(sum(c.checked),0),1)
        from counts c where c.day between w.start_date and w.end_date and c.status='approved'),
      'count_variance_units',(select coalesce(sum(c.variance),0) from counts c
        where c.day between w.start_date and w.end_date and c.status='approved'),
      'tasks_completed',(select count(*) from tasks t where t.day between w.start_date and w.end_date and t.status='completed'),
      'task_minutes',(select round(avg(t.minutes),1) from tasks t where t.day between w.start_date and w.end_date and t.status='completed')
    ) metrics from windows w
  ), sales_days as (
    select s.day,count(*) orders from sales s where s.status not in ('draft','cancelled') group by s.day
  ), ship_days as (
    select s.day,count(*) shipments,sum(s.units) units from posted s group by s.day
  ), task_days as (
    select t.day,count(*) completed from tasks t where t.status='completed' group by t.day
  ), count_days as (
    select c.day,count(*) approved from counts c where c.status='approved' group by c.day
  ), days as (
    select first_day+g.day as day from generate_series(0,p_days-1) g(day)
  ), trends as (
    select d.day,coalesce(o.orders,0) orders,coalesce(s.shipments,0) shipments,coalesce(s.units,0) shipped_units,
      coalesce(m.units,0) received_units,coalesce(t.completed,0) tasks,coalesce(c.approved,0) counts
    from days d left join sales_days o using(day) left join ship_days s using(day)
    left join movement m using(day) left join task_days t using(day) left join count_days c using(day)
  ), carrier_issues as (
    select count(*) total from (
      select o.id from sales_orders o where o.tenant_id=tid and o.delivery_status in ('return_to_sender','failure','cancelled','error','available_for_pickup')
      union all
      select c.id from shipment_cartons c where c.tenant_id=tid and c.delivery_status in ('return_to_sender','failure','cancelled','error','available_for_pickup')
    ) flags
  ), now_metrics as (
    select jsonb_build_object(
      'active_products',(select count(*) from inventory),
      'units_in_stock',(select coalesce(sum(w.stock_units),0) from warehouse w where p_location is null or w.warehouse_id=p_location),
      'inventory_value',(select coalesce(sum(w.stock_value),0) from warehouse w where p_location is null or w.warehouse_id=p_location),
      'restricted_units',(select coalesce(sum(w.unavailable_units),0) from warehouse w where p_location is null or w.warehouse_id=p_location),
      'low_stock_skus',(select count(*) from inventory i where i.state='low'),
      'stockout_skus',(select count(*) from inventory i where i.state='out'),
      'expiring_units',(select coalesce(sum(i.expiring),0) from inventory i),
      'committed_units',case when p_location is null then (select coalesce(sum(r.quantity),0) from order_reservations r where r.tenant_id=tid) end,
      'open_orders',(select count(*) from sales s where s.status in ('confirmed','picking')),
      'open_order_units',(select coalesce(sum(s.remaining),0) from sales s where s.status in ('confirmed','picking')),
      'aging_orders',(select count(*) from sales s where s.status in ('confirmed','picking') and s.created_at<now()-interval '48 hours'),
      'carrier_exceptions',(select total from carrier_issues),
      'late_purchase_orders',(select count(*) from purchases p where p.status in ('approved','sent','partial') and p.expected_date<today and p.remaining>0),
      'purchase_orders_open',(select count(*) from purchases p where p.status in ('approved','sent','partial')),
      'units_on_order',(select coalesce(sum(p.remaining),0) from purchases p where p.status in ('approved','sent','partial')),
      'purchase_approvals',(select count(*) from purchases p where p.status='pending_approval'),
      'overdue_counts',(select count(*) from counts c where c.status in ('planned','in_progress','pending_review') and c.planned_date<today),
      'awaiting_review',(select count(*) from counts c where c.status='pending_review'),
      'open_tasks',(select count(*) from tasks t where t.status in ('pending','assigned','in_progress')),
      'aging_putaway',(select count(*) from tasks t where t.status in ('pending','assigned','in_progress') and t.task_type='putaway' and t.created_at<now()-interval '24 hours'),
      'open_picks',(select count(*) from tasks t where t.status in ('pending','assigned','in_progress') and t.task_type='pick')
    ) metrics
  )
  select jsonb_build_object(
    'start',first_day,'end',today,'previous_start',previous_day,'previous_end',first_day-1,'time_zone',zone,'currency',currency,
    'metrics',(select n.metrics from now_metrics n)||(select m.metrics from period_metrics m where m.name='current'),
    'previous',(select m.metrics from period_metrics m where m.name='previous'),
    'trend',coalesce((select jsonb_agg(to_jsonb(g) order by g.day) from trends g),'[]'::jsonb),
    'warehouses',coalesce((select jsonb_agg(to_jsonb(w) order by w.warehouse_name) from warehouse w),'[]'::jsonb),
    'inventory',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select * from inventory i order by case i.state when 'out' then 1 when 'low' then 2 when 'expiring' then 3
        when 'restricted' then 4 else 5 end, i.value desc,i.sku,i.id limit 150) q),'[]'::jsonb),
    'backlog',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select s.id,s.order_number,coalesce(c.name,'Unassigned customer') customer,s.status,s.remaining,s.value,
        round(extract(epoch from now()-s.created_at)/3600,1) hours
      from sales s left join customers c on c.id=s.customer_id and c.tenant_id=tid
      where s.status in ('confirmed','picking') order by s.created_at,s.id limit 150) q),'[]'::jsonb),
    'inbound',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select p.id,p.po_number,coalesce(s.name,'Unassigned supplier') supplier,p.status,p.expected_date,p.remaining
      from purchases p left join suppliers s on s.id=p.supplier_id and s.tenant_id=tid
      where p.status in ('pending_approval','approved','sent','partial')
      order by p.expected_date nulls last,p.id limit 150) q),'[]'::jsonb),
    'counts',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select c.id,c.count_number,c.status,c.planned_date,c.checked,c.variance from counts c
      where c.status in ('planned','in_progress','pending_review')
      order by c.planned_date nulls last,c.id limit 150) q),'[]'::jsonb),
    'tasks',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select t.id,t.title,t.task_type,t.status,t.priority,round(extract(epoch from now()-t.created_at)/3600,1) hours
      from tasks t where t.status in ('pending','assigned','in_progress')
      order by t.priority,t.created_at,t.id limit 150) q),'[]'::jsonb)
  ) into result;
  return result;
end $$;

create function public.suite_purchasing_report(p_days integer default 30) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare
  tid uuid := public.suite_report_tenant('purchasing');
  zone text;
  today date;
  start_day date;
  result jsonb;
begin
  if p_days is null or p_days not in (7,30,90) then raise exception 'Choose 7, 30, or 90 days'; end if;
  select coalesce(z.name,'UTC') into zone
    from tenants t left join pg_timezone_names z on z.name=t.settings->>'timezone' where t.id=tid;
  today := (now() at time zone zone)::date;
  start_day := today-p_days+1;
  with queue as materialized (
    select p.id,p.po_number,p.status,p.expected_date,p.created_at,coalesce(s.name,'Unassigned supplier') supplier,
      coalesce(w.name,'No warehouse') warehouse,coalesce(l.remaining,0) remaining,coalesce(l.value,0) commitment,
      coalesce(l.received,0) received,coalesce(l.ordered,0) ordered,
      case when p.status='pending_approval' then 'approval'
        when p.expected_date<today and l.remaining>0 then 'overdue'
        when p.status='partial' then 'partial'
        when p.expected_date between today and today+6 then 'due'
        else 'open' end priority
    from purchase_orders p
    left join suppliers s on s.id=p.supplier_id and s.tenant_id=tid
    left join locations w on w.id=p.location_id and w.tenant_id=tid
    left join lateral (
      select sum(l.quantity_ordered) ordered,sum(l.quantity_received) received,
        sum(greatest(l.quantity_ordered-coalesce(l.quantity_received,0),0)) remaining,
        sum(greatest(l.quantity_ordered-coalesce(l.quantity_received,0),0)*l.unit_cost) value
      from po_lines l where l.tenant_id=tid and l.po_id=p.id
    ) l on true
    where p.tenant_id=tid and p.status in ('pending_approval','approved','sent','partial')
  ), suppliers_report as materialized (
    select * from public.supplier_scorecards(start_day,today)
  ), receiving as (
    select d.po_id,p.po_number,d.created_at,d.po_line_id,d.request_id,d.usable_quantity,d.damaged_quantity,
      d.remaining_quantity,d.confirmed_shortage,coalesce(d.lot_number,'') lot,coalesce(pr.sku,'') sku
    from po_receiving_discrepancies d
    join purchase_orders p on p.id=d.po_id and p.tenant_id=tid
    join po_lines l on l.id=d.po_line_id and l.tenant_id=tid
    join products pr on pr.id=l.product_id and pr.tenant_id=tid
    where d.tenant_id=tid and d.created_at>=(start_day::timestamp at time zone zone)
      and (d.damaged_quantity>0 or d.confirmed_shortage or d.remaining_quantity>0)
  )
  select jsonb_build_object(
    'metrics',jsonb_build_object(
      'open_commitment',(select coalesce(sum(q.commitment),0) from queue q where q.priority<>'approval'),
      'open_units',(select coalesce(sum(q.remaining),0) from queue q where q.priority<>'approval'),
      'approvals',(select count(*) from queue q where q.priority='approval'),
      'late',(select count(*) from queue q where q.priority='overdue'),
      'partial',(select count(*) from queue q where q.status='partial'),
      'due_week',(select count(*) from queue q where q.priority<>'approval' and q.expected_date between today and today+6),
      'usable_fill',(select round(100*sum(s.usable_units)::numeric/nullif(sum(s.ordered_units),0),1) from suppliers_report s),
      'on_time',(select round(100*sum(s.on_time_completions)::numeric/nullif(sum(s.timed_completions),0),1) from suppliers_report s),
      'exceptions',(select count(*) from receiving)
    ),
    'queue_total',(select count(*) from queue),
    'queue',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select * from queue r order by case r.priority when 'approval' then 1 when 'overdue' then 2 else 3 end,
        r.expected_date nulls last,r.created_at,r.id limit 200) q),'[]'::jsonb),
    'suppliers',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select * from suppliers_report s order by s.overdue_pos desc,s.supplier_name,s.supplier_id limit 200) q),'[]'::jsonb),
    'receiving',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select * from receiving r order by r.created_at desc,r.request_id,r.po_line_id limit 100) q),'[]'::jsonb)
  ) into result;
  return result;
end $$;

create function public.suite_commerce_report(p_days integer default 30) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare
  tid uuid := public.suite_report_tenant('commerce');
  since timestamptz;
  result jsonb;
begin
  if p_days is null or p_days not in (7,30,90) then raise exception 'Choose 7, 30, or 90 days'; end if;
  since := now()-make_interval(days=>p_days);
  with imports as materialized (
    select distinct w.order_id from woocommerce_imports w where w.tenant_id=tid and w.order_id is not null
  ), channels as materialized (
    select o.id,o.order_number,o.status,o.created_at,o.customer_id,coalesce(c.name,'Unassigned customer') customer,
      case when i.order_id is not null then 'WooCommerce'
        when o.order_number like 'SHOPIFY-%' then 'Shopify' else 'Wholesale Portal' end channel,
      coalesce(l.value,0) value,coalesce(l.remaining,0) remaining
    from sales_orders o left join imports i on i.order_id=o.id
    left join customers c on c.id=o.customer_id and c.tenant_id=tid
    left join lateral (
      select sum(s.quantity_ordered*s.unit_price) value,sum(greatest(s.quantity_ordered-s.quantity_shipped,0)) remaining
      from sales_order_lines s where s.tenant_id=tid and s.order_id=o.id
    ) l on true
    where o.tenant_id=tid and (o.created_at>=since or o.status in ('confirmed','picking'))
      and (i.order_id is not null or o.order_number like 'WEB-%' or o.order_number like 'SHOPIFY-%')
  ), channel_totals as (
    select c.channel,count(*) filter (where c.created_at>=since and c.status not in ('draft','cancelled')) orders,
      count(*) filter(where c.status in ('confirmed','picking')) open_orders,
      count(distinct c.customer_id) filter(where c.created_at>=since and c.status not in ('draft','cancelled')) buyers,
      coalesce(sum(c.value) filter(where c.created_at>=since and c.status not in ('draft','cancelled')),0) value
    from channels c group by c.channel
  ), catalog as materialized (
    select p.id,p.sku,p.name,p.price,
      greatest(0,coalesce(l.units,0)-coalesce(r.units,0)) sellable,
      coalesce(v.tiers,0) tiers
    from products p
    left join lateral (
      select sum(l.quantity_on_hand) units from lots l
      where l.tenant_id=tid and l.product_id=p.id and l.quantity_on_hand>0 and l.status='active'
        and (l.expiration_date is null or l.expiration_date>=current_date)
        and not exists(select 1 from quarantine_holds h where h.tenant_id=tid and h.lot_id=l.id and h.status in ('held','rejected'))
    ) l on true
    left join lateral (
      select sum(r.quantity) units from order_reservations r where r.tenant_id=tid and r.product_id=p.id
    ) r on true
    left join lateral (
      select count(*) tiers from commerce_volume_prices v where v.tenant_id=tid and v.product_id=p.id
    ) v on true
    where p.tenant_id=tid and not p.is_archived and (
      not exists(select 1 from commerce_storefronts s where s.tenant_id=tid and s.curated)
      or exists(select 1 from commerce_catalog_products c where c.tenant_id=tid and c.product_id=p.id))
  )
  select jsonb_build_object(
    'metrics',jsonb_build_object(
      'order_value',(select coalesce(sum(c.value),0) from channel_totals c),
      'orders',(select coalesce(sum(c.orders),0) from channel_totals c),
      'open_orders',(select coalesce(sum(c.open_orders),0) from channel_totals c),
      'buyers',(select count(distinct c.customer_id) from channels c where c.created_at>=since and c.status not in ('draft','cancelled')),
      'published',(select count(*) from catalog),
      'stockouts',(select count(*) from catalog c where c.sellable=0),
      'price_tiers',(select coalesce(sum(c.tiers),0) from catalog c),
      'import_issues',(select count(*) from woocommerce_imports w where w.tenant_id=tid and w.order_id is null)
    ),
    'channels',coalesce((select jsonb_agg(to_jsonb(c) order by c.channel) from channel_totals c),'[]'::jsonb),
    'catalog',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select * from catalog c order by c.sellable,c.sku,c.id limit 200) q),'[]'::jsonb),
    'orders',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select id,order_number,status,created_at,customer,channel,value,remaining
      from channels c order by (c.status in ('confirmed','picking')) desc,c.created_at desc,c.id limit 200) q),'[]'::jsonb),
    'order_total',(select count(*) from channels)
  ) into result;
  return result;
end $$;

create function public.suite_pos_report(p_days integer default 30) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare
  tid uuid := public.suite_report_tenant('pos');
  since timestamptz;
  result jsonb;
begin
  if p_days is null or p_days not in (7,30,90) then raise exception 'Choose 7, 30, or 90 days'; end if;
  since := now()-make_interval(days=>p_days);
  with sales as materialized (
    select s.id,s.order_id,s.shift_id,s.total,s.tax,s.tendered,s.change,s.payment_method,s.created_at,s.items,
      o.order_number,r.id register_id,coalesce(r.name,'Unassigned register') register_name,coalesce(w.name,'Unassigned store') warehouse
    from pos_sales s left join pos_register_shifts h on h.id=s.shift_id and h.tenant_id=tid
    left join pos_registers r on r.id=h.register_id and r.tenant_id=tid
    left join locations w on w.id=r.location_id and w.tenant_id=tid
    left join sales_orders o on o.id=s.order_id and o.tenant_id=tid
    where s.tenant_id=tid and s.created_at>=since
  ), register_sales as (
    select s.register_id,s.register_name,s.warehouse,count(*) transactions, sum(s.total-s.tax) net_sales,
      coalesce(sum(s.total) filter(where s.payment_method='cash'),0) cash,
      coalesce(sum(s.total) filter(where s.payment_method='card'),0) card
    from sales s group by s.register_id,s.register_name,s.warehouse
  ), drawer_position as (
    select h.id,h.register_id,r.name register_name,h.opened_at,h.opening_cash,
      h.opening_cash+coalesce(s.cash,0)-coalesce(refunds.amount,0)+coalesce(a.amount,0) expected,
      coalesce(s.transactions,0) transactions
    from pos_register_shifts h join pos_registers r on r.id=h.register_id and r.tenant_id=tid
    left join lateral (select sum(s.total) filter(where s.payment_method='cash') cash,count(*) transactions
      from pos_sales s where s.tenant_id=tid and s.shift_id=h.id) s on true
    left join lateral (select sum(r.amount) amount from pos_sale_returns r
      where r.tenant_id=tid and r.shift_id=h.id and r.payment_method='cash' and r.status='refunded') refunds on true
    left join lateral (select sum(d.amount) amount from pos_cash_drawer_entries d
      where d.tenant_id=tid and d.shift_id=h.id) a on true
    where h.tenant_id=tid and h.closed_at is null
  ), product_sales as (
    select i.line->>'sku' sku,max(i.line->>'label') name,sum((i.line->>'quantity')::numeric) units
    from sales s cross join lateral jsonb_array_elements(s.items) i(line)
    where i.line->>'sku' is not null
    group by i.line->>'sku'
  )
  select jsonb_build_object(
    'metrics',jsonb_build_object(
      'net_sales',(select coalesce(sum(s.total-s.tax),0) from sales s),
      'transactions',(select count(*) from sales),
      'average_sale',(select round(avg(s.total-s.tax),2) from sales s),
      'tax',(select coalesce(sum(s.tax),0) from sales s),
      'refunds',(select coalesce(sum(r.amount),0) from pos_sale_returns r
        where r.tenant_id=tid and r.status='refunded' and r.created_at>=since),
      'open_drawers',(select count(*) from drawer_position),
      'drawer_cash',(select coalesce(sum(d.expected),0) from drawer_position d),
      'cash_variance',(select coalesce(sum(abs(h.variance)),0) from pos_register_shifts h where h.tenant_id=tid and h.closed_at>=since),
      'payment_review',(select count(*) from pos_card_attempts a where a.tenant_id=tid and a.status in ('pending','paid','paid_review','refund_pending'))
    ),
    'drawers',coalesce((select jsonb_agg(to_jsonb(d) order by d.register_name,d.id) from drawer_position d),'[]'::jsonb),
    'registers',coalesce((select jsonb_agg(to_jsonb(r) order by r.net_sales desc,r.register_name) from register_sales r),'[]'::jsonb),
    'products',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select * from product_sales p order by p.units desc,p.sku limit 25) q),'[]'::jsonb),
    'receipts',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select s.id,s.order_id,s.order_number,s.register_name,s.total,s.tax,s.tendered,s.change,s.payment_method,s.created_at
      from sales s order by s.created_at desc,s.id limit 150) q),'[]'::jsonb)
  ) into result;
  return result;
end $$;

create function public.suite_shipping_report(p_days integer default 30) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare
  tid uuid := public.suite_report_tenant('shipping');
  since timestamptz;
  result jsonb;
begin
  if p_days is null or p_days not in (7,30,90) then raise exception 'Choose 7, 30, or 90 days'; end if;
  since := now()-make_interval(days=>p_days);
  with parcels as materialized (
    select o.id,o.order_number,coalesce(nullif(o.carrier,''),'Unassigned carrier') carrier,o.delivery_status,
      o.tracking_number,o.tracking_updated_at,o.shipping_rate,o.ship_date,
      exists(select 1 from shipments s left join shipment_cartons c on c.shipment_id=s.id and c.tenant_id=tid
        where s.tenant_id=tid and s.order_id=o.id
          and (nullif(s.tracking_number,'') is not null or nullif(c.tracking_number,'') is not null)) shipment_tracking
    from sales_orders o where o.tenant_id=tid and o.status='shipped' and o.ship_date>=since::date
      and not exists (select 1 from pos_sales pos where pos.tenant_id=tid and pos.order_id=o.id)
  ), carriers as (
    select p.carrier,count(*) orders,count(*) filter(where p.delivery_status='delivered') delivered,
      count(*) filter(where p.delivery_status in ('in_transit','out_for_delivery','pre_transit')) in_transit,
      count(*) filter(where p.delivery_status in ('return_to_sender','failure','cancelled','error','available_for_pickup')) exceptions,
      count(*) filter(where nullif(p.tracking_number,'') is null and not p.shipment_tracking) missing_tracking,
      sum(p.shipping_rate) recorded_cost
    from parcels p group by p.carrier
  ), loads as materialized (
    select l.status,l.planned_pickup,l.delivered_at,l.dispatched_at,l.estimated_cost
    from freight_loads l where l.tenant_id=tid and (l.planned_pickup>=since or l.status in ('planned','dispatched'))
  ), exceptions as materialized (select * from public.delivery_exception_queue(null))
  select jsonb_build_object(
    'metrics',jsonb_build_object(
      'shipped_orders',(select count(*) from parcels),
      'delivered_orders',(select count(*) from parcels p where p.delivery_status='delivered'),
      'missing_tracking',(select coalesce(sum(c.missing_tracking),0) from carriers c),
      'carrier_exceptions',(select coalesce(max(e.total),0) from exceptions e),
      'planned_loads',(select count(*) from loads l where l.status='planned'),
      'late_pickups',(select count(*) from loads l where l.status='planned' and l.planned_pickup<now()),
      'in_transit',(select count(*) from loads l where l.status='dispatched'),
      'planned_cost',(select coalesce(sum(l.estimated_cost),0) from loads l where l.status='planned')
    ),
    'carriers',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select * from carriers c order by c.exceptions desc,c.orders desc,c.carrier limit 100) q),'[]'::jsonb),
    'exceptions',coalesce((select jsonb_agg(to_jsonb(e) order by e.updated_at desc nulls last,e.source_id) from exceptions e),'[]'::jsonb),
    'untracked',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select p.id,p.order_number,p.carrier,p.ship_date from parcels p where nullif(p.tracking_number,'') is null and not p.shipment_tracking
      order by p.ship_date desc,p.id limit 100) q),'[]'::jsonb)
  ) into result;
  return result;
end $$;

create function public.suite_manufacturing_report(p_days integer default 30) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare
  tid uuid := public.suite_report_tenant('manufacturing');
  since timestamptz;
  result jsonb;
begin
  if p_days is null or p_days not in (7,30,90) then raise exception 'Choose 7, 30, or 90 days'; end if;
  since := now()-make_interval(days=>p_days);
  with jobs as materialized (
    select j.id,j.job_number,j.kit_id,j.bom_revision_id,j.quantity,j.produced_quantity,j.scrapped_quantity,j.rework_quantity,
      greatest(j.quantity-j.produced_quantity-j.scrapped_quantity-j.rework_quantity,0) remaining,
      j.status,j.due_date,j.completed_at,j.bom,w.location_id,w.name work_center,
      j.material_cost,j.labor_cost,j.overhead_cost,k.name kit,
      coalesce(j.material_cost,0)+coalesce(j.labor_cost,0)+coalesce(j.overhead_cost,0) total_cost
    from production_jobs j join kits k on k.id=j.kit_id and k.tenant_id=tid
    left join manufacturing_work_centers w on w.id=j.work_center_id and w.tenant_id=tid and w.active
    where j.tenant_id=tid and (j.status in ('planned','in_progress') or j.completed_at>=since)
  ), materials as materialized (select * from public.production_material_plan()), demand as (
    select j.id job_id,r.product_id,r.name,r.sku,sum(r.quantity::bigint*j.remaining) needed,
      j.due_date,j.job_number,j.location_id
    from jobs j cross join lateral jsonb_to_recordset(j.bom) as r(product_id uuid,sku text,name text,quantity integer)
    where j.status in ('planned','in_progress')
    group by j.id,r.product_id,r.name,r.sku,j.due_date,j.job_number,j.location_id
  ), local_balances as (
    select d.product_id,d.location_id,coalesce(sum(
      case when b.all_units<=l.quantity_on_hand then b.local_units
        + case when l.location_id=d.location_id then l.quantity_on_hand-b.all_units else 0 end
        else 0 end),0) available
    from (select distinct product_id,location_id from demand where location_id is not null) d
    left join lots l on l.tenant_id=tid and l.product_id=d.product_id and l.status='active' and l.quantity_on_hand>0
      and (l.expiration_date is null or l.expiration_date>=current_date)
      and not exists(select 1 from quarantine_holds h where h.tenant_id=tid and h.lot_id=l.id and h.status in ('held','rejected'))
    left join lateral (
      select coalesce(sum(i.quantity) filter(where b.location_id=d.location_id and b.is_active),0) local_units,
        coalesce(sum(i.quantity),0) all_units
      from bin_inventory i join bins b on b.id=i.bin_id and b.tenant_id=tid
      where i.tenant_id=tid and i.lot_id=l.id and i.product_id=l.product_id
    ) b on l.id is not null
    group by d.product_id,d.location_id
  ), allocation as (
    select d.*,
      case when p.is_archived or p.is_serial_tracked then d.needed else greatest(0,
        sum(d.needed) over(partition by d.product_id order by d.due_date,d.job_number)-coalesce(m.available,0),
        case when d.location_id is not null then
          sum(d.needed) over(partition by d.product_id,d.location_id order by d.due_date,d.job_number)-coalesce(l.available,0)
        else 0 end)
      end short
    from demand d join products p on p.id=d.product_id and p.tenant_id=tid
    left join materials m on m.product_id=d.product_id
    left join local_balances l on l.product_id=d.product_id and l.location_id=d.location_id
  ), readiness as materialized (
    select a.job_id,jsonb_agg(jsonb_build_object(
      'sku',a.sku,'name',a.name,'needed',a.needed,
      'projected_short',least(a.needed,a.short)
    ) order by a.sku) components,count(*) filter(where a.needed>0 and a.short>0) problems
    from allocation a group by a.job_id
  ), completed as (
    select j.kit_id,j.kit,count(*) jobs,sum(j.produced_quantity) units,sum(j.material_cost) material,
      sum(j.labor_cost) labor,sum(j.overhead_cost) overhead,sum(j.total_cost) total_cost,
      round(sum(j.total_cost)/nullif(sum(j.produced_quantity),0),2) unit_cost
    from jobs j where j.status='completed' group by j.kit_id,j.kit
  )
  select jsonb_build_object(
    'metrics',jsonb_build_object(
      'planned_jobs',(select count(*) from jobs j where j.status='planned'),
      'active_jobs',(select count(*) from jobs j where j.status='in_progress'),
      'late_jobs',(select count(*) from jobs j where j.status in ('planned','in_progress') and j.due_date<current_date),
      'blocked_jobs',(select count(*) from readiness r where r.problems>0),
      'units_planned',(select coalesce(sum(j.remaining),0) from jobs j where j.status in ('planned','in_progress')),
      'units_completed',(select coalesce(sum(c.units),0) from completed c),
      'rework_units',(select coalesce(sum(j.rework_quantity),0) from jobs j where j.status='in_progress'),
      'runs_posted',(select count(*) from manufacturing_runs r where r.tenant_id=tid and r.posted_at>=since),
      'cost_posted',(select coalesce(sum(c.total_cost),0) from completed c),
      'on_time',(select round(100*count(*) filter(where j.completed_at::date<=j.due_date)::numeric/nullif(count(*),0),1)
        from jobs j where j.status='completed')
    ),
    'schedule',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select j.id,j.job_number,j.bom_revision_id,j.kit,j.work_center,j.remaining,j.status,j.due_date,r.problems,r.components
      from jobs j join readiness r on r.job_id=j.id order by j.due_date,j.job_number limit 200) q),'[]'::jsonb),
    'materials',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select * from materials m order by m.shortage desc,m.first_due,m.sku,m.product_id limit 200) q),'[]'::jsonb),
    'completed',coalesce((select jsonb_agg(to_jsonb(q)) from (
      select * from completed c order by c.total_cost desc,c.kit,c.kit_id limit 100) q),'[]'::jsonb)
  ) into result;
  return result;
end $$;

revoke all on function public.suite_report_tenant(text),
  public.suite_analytics_report(integer,uuid),public.suite_purchasing_report(integer),
  public.suite_commerce_report(integer),public.suite_pos_report(integer),
  public.suite_shipping_report(integer),public.suite_manufacturing_report(integer) from public,anon,authenticated;
grant execute on function public.suite_report_tenant(text),
  public.suite_analytics_report(integer,uuid),public.suite_purchasing_report(integer),
  public.suite_commerce_report(integer),public.suite_pos_report(integer),
  public.suite_shipping_report(integer),public.suite_manufacturing_report(integer) to authenticated;

commit;
