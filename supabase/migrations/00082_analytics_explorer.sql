begin;

create function public.suite_analytics_explore(
  p_days integer default 30,p_location uuid default null,p_metric text default null,
  p_previous boolean default false,p_from date default null,p_to date default null,
  p_segment text default null,p_search text default null,p_offset integer default 0
) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare
  tid uuid := public.suite_report_tenant('analytics');
  zone text;
  currency text;
  today date;
  first_day date;
  previous_day date;
  previous_start timestamptz;
  scope_start date;
  scope_end date;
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

  if p_offset is null or p_offset not between 0 and 1000000 or length(p_search)>120 or length(p_segment)>80 then
    raise exception 'Invalid drill-down filters';
  end if;
  scope_start := case when p_previous then previous_day else first_day end;
  scope_end := case when p_previous then first_day-1 else today end;
  if coalesce(p_from,scope_start)<scope_start or coalesce(p_to,scope_end)>scope_end
      or coalesce(p_to,scope_end)<coalesce(p_from,scope_start) then
    raise exception 'Choose dates inside the reporting period';
  end if;
  scope_start := coalesce(p_from,scope_start);
  scope_end := coalesce(p_to,scope_end);

  with locations_in_scope as materialized (
    select w.id,w.name from locations w where w.tenant_id=tid and w.is_active
  ), stock as materialized (
    select l.id,l.product_id,l.location_id,l.quantity_on_hand,l.lot_number,l.expiration_date,
      coalesce(l.cost_at_receipt,0) cost_at_receipt,
      (p.is_archived or l.status is distinct from 'active' or coalesce(l.expiration_date<today,false)
       or exists(select 1 from quarantine_holds h
         where h.tenant_id=tid and h.lot_id=l.id and h.status in ('held','rejected'))) restricted
    from lots l join products p on p.id=l.product_id and p.tenant_id=tid
    where l.tenant_id=tid and l.quantity_on_hand>0
  ), bin_units as (
    select i.lot_id,b.location_id,sum(i.quantity) units from stock s
    join bin_inventory i on i.lot_id=s.id and i.tenant_id=tid and i.product_id=s.product_id
    join bins b on b.id=i.bin_id and b.tenant_id=tid
    where i.quantity>0
    group by i.lot_id,b.location_id
  ), bin_totals as (
    select b.lot_id,sum(b.units) units from bin_units b group by b.lot_id
  ), assigned as materialized (
    select b.lot_id,w.id warehouse_id,b.units from bin_units b
    join locations_in_scope w on w.id=b.location_id
    join stock s on s.id=b.lot_id join bin_totals t on t.lot_id=b.lot_id
    where t.units<=s.quantity_on_hand
    union all
    select s.id,w.id,(s.quantity_on_hand-coalesce(b.units,0))::bigint
    from stock s join locations_in_scope w on w.id=s.location_id left join bin_totals b on b.lot_id=s.id
    where s.quantity_on_hand>coalesce(b.units,0)
  ), assigned_totals as (
    select a.lot_id,sum(a.units) units from assigned a group by a.lot_id
  ), allocation as (
    select a.lot_id,a.warehouse_id,sum(a.units) units from assigned a group by a.lot_id,a.warehouse_id
    union all
    select s.id,null,(s.quantity_on_hand-coalesce(a.units,0)) from stock s
    left join assigned_totals a on a.lot_id=s.id where s.quantity_on_hand>coalesce(a.units,0)
  ), positions as materialized (
    select a.lot_id,a.warehouse_id,s.product_id,a.units,s.lot_number,s.expiration_date,s.cost_at_receipt,
      s.restricted or a.warehouse_id is null restricted
    from allocation a join stock s on s.id=a.lot_id
  ), scoped_stock as materialized (
    select * from positions s where p_location is null or s.warehouse_id=p_location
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
    select o.id,o.order_number,o.customer_id,o.status,o.created_at,o.ship_date,o.delivery_status,o.tracking_number,
      case when o.created_at<now()-interval '48 hours' then 'over_48'
        when o.created_at<now()-interval '24 hours' then '24_to_48' else 'under_24' end age_band,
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
    select s.id,s.order_id,(s.shipped_at at time zone zone)::date as day,s.shipped_at,s.tracking_number,
      (extract(epoch from s.shipped_at-o.created_at)/3600) hours_to_ship,coalesce(l.units,0) units
    from shipments s join sales_orders o on o.id=s.order_id and o.tenant_id=tid
    left join lateral (select sum(i.quantity) units from shipment_lines i
      where i.tenant_id=tid and i.shipment_id=s.id) l on true
    where s.tenant_id=tid and s.shipped_at>=previous_start
  ), first_ship as (
    select distinct on (p.order_id) p.order_id,p.id,p.tracking_number,p.hours_to_ship hours,p.day from posted p
    where p.hours_to_ship>=0 and not exists (
      select 1 from shipments s where s.tenant_id=tid and s.order_id=p.order_id and s.shipped_at<previous_start
    )
    order by p.order_id,p.shipped_at,p.id
  ), purchases as materialized (
    select p.id,p.po_number,p.status,p.order_date,p.expected_date,p.total_amount,p.supplier_id,p.location_id,
      coalesce(l.remaining,0) remaining
    from purchase_orders p left join lateral (
      select sum(greatest(0,l.quantity_ordered-coalesce(l.quantity_received,0))) remaining
      from po_lines l where l.tenant_id=tid and l.po_id=p.id
    ) l on true
    where p.tenant_id=tid and (p_location is null or p.location_id=p_location)
      and (p.order_date>=previous_day or p.status in ('pending_approval','approved','sent','partial'))
  ), receipts as materialized (
    select m.id,m.product_id,m.lot_id,m.reference_number,m.quantity,
      coalesce(m.report_location_id::text,m.metadata->>'location_id',l.location_id::text) location_key,
      (m.created_at at time zone zone)::date as day
    from stock_movements m left join lots l on l.id=m.lot_id and l.tenant_id=tid
    where m.tenant_id=tid and m.movement_type='receive' and m.quantity>0 and m.created_at>=previous_start
      and (p_location is null or coalesce(m.report_location_id::text,m.metadata->>'location_id',l.location_id::text)=p_location::text)
  ), movement as (
    select m.day,sum(m.quantity) units from receipts m group by m.day
  ), damage_lines as materialized (
    select d.po_id,d.po_line_id,d.request_id,d.damaged_quantity,d.lot_number,p.po_number,p.location_id,
      (d.created_at at time zone zone)::date as day
    from po_receiving_discrepancies d join purchase_orders p on p.id=d.po_id and p.tenant_id=tid
    where d.tenant_id=tid and d.created_at>=previous_start and (p_location is null or p.location_id=p_location)
      and d.damaged_quantity>0
  ), damaged as (
    select d.day,sum(d.damaged_quantity) units from damage_lines d group by d.day
  ), counts as materialized (
    select c.id,c.count_number,c.planned_date,c.status,c.location_id,(c.approved_at at time zone zone)::date as day,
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
    select t.id,t.title,t.task_type,t.status,t.priority,t.created_at,t.location_id,(t.completed_at at time zone zone)::date as day,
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
    select previous_day+g.day as day from generate_series(0,p_days*2-1) g(day)
  ), trends as (
    select d.day,coalesce(o.orders,0) orders,coalesce(s.shipments,0) shipments,coalesce(s.units,0) shipped_units,
      coalesce(m.units,0) received_units,coalesce(t.completed,0) tasks,coalesce(c.approved,0) counts
    from days d left join sales_days o using(day) left join ship_days s using(day)
    left join movement m using(day) left join task_days t using(day) left join count_days c using(day)
  ), active_sales as (
    select s.* from sales s where s.status in ('confirmed','picking')
  ), open_purchases as (
    select p.* from purchases p where p.status in ('approved','sent','partial')
  ), active_counts as (
    select c.* from counts c where c.status in ('planned','in_progress','pending_review')
  ), active_tasks as (
    select t.* from tasks t where t.status in ('pending','assigned','in_progress')
  ), carrier_issues as (
    select 'order'::text kind,o.id,o.order_number,o.order_number reference,o.delivery_status,o.tracking_updated_at
    from sales_orders o where o.tenant_id=tid and o.delivery_status in ('return_to_sender','failure','cancelled','error','available_for_pickup')
    union all
    select 'carton',c.id,o.order_number,c.carton_number,c.delivery_status,c.tracking_updated_at
    from shipment_cartons c join shipments s on s.tenant_id=tid and s.id=c.shipment_id
    join sales_orders o on o.tenant_id=tid and o.id=s.order_id
    where c.tenant_id=tid and c.delivery_status in ('return_to_sender','failure','cancelled','error','available_for_pickup')
  ), warehouse_balances as (
    select p.warehouse_id,sum(p.units) units,sum(p.units*p.cost_at_receipt) value,
      sum(p.units) filter(where p.restricted) unavailable,count(distinct p.product_id) skus
    from positions p group by p.warehouse_id
  ), warehouse as (
    select w.id warehouse_id,w.name warehouse_name,coalesce(a.units,0) stock_units,coalesce(a.value,0) stock_value,
      coalesce(a.unavailable,0) unavailable_units,coalesce(a.skus,0) stocked_skus,
      (select count(*) from scan_tasks t where t.tenant_id=tid and t.location_id=w.id and t.task_type='pick'
        and t.status in ('pending','assigned','in_progress')) open_picks,
      (select count(*) from cycle_counts c where c.tenant_id=tid and c.location_id=w.id and c.planned_date<today
        and c.status in ('planned','in_progress','pending_review')) overdue_counts
    from locations_in_scope w left join warehouse_balances a on a.warehouse_id=w.id
    union all
    select null,'Needs Location Review',a.units,a.value,a.unavailable,a.skus,0,0
    from warehouse_balances a where a.warehouse_id is null
  ), now_metrics as (
    select jsonb_build_object(
      'active_products',(select count(*) from inventory),
      'units_in_stock',(select coalesce(sum(w.stock_units),0) from warehouse w where p_location is null or w.warehouse_id=p_location),
      'inventory_value',(select coalesce(sum(w.stock_value),0) from warehouse w where p_location is null or w.warehouse_id=p_location),
      'restricted_units',(select coalesce(sum(w.unavailable_units),0) from warehouse w where p_location is null or w.warehouse_id=p_location),
      'low_stock_skus',(select count(*) from inventory i where i.state='low'),
      'stockout_skus',(select count(*) from inventory i where i.state='out'),
      'expiring_units',(select coalesce(sum(i.expiring),0) from inventory i),
      'committed_units',(select coalesce(sum(r.quantity),0) from order_reservations r where r.tenant_id=tid),
      'open_orders',(select count(*) from active_sales s),
      'open_order_units',(select coalesce(sum(s.remaining),0) from active_sales s),
      'aging_orders',(select count(*) from sales s where s.status in ('confirmed','picking') and s.created_at<now()-interval '48 hours'),
      'carrier_exceptions',(select count(*) from carrier_issues),
      'late_purchase_orders',(select count(*) from purchases p where p.status in ('approved','sent','partial') and p.expected_date<today and p.remaining>0),
      'purchase_orders_open',(select count(*) from open_purchases p),
      'units_on_order',(select coalesce(sum(p.remaining),0) from open_purchases p),
      'purchase_approvals',(select count(*) from purchases p where p.status='pending_approval'),
      'overdue_counts',(select count(*) from active_counts c where c.planned_date<today),
      'awaiting_review',(select count(*) from counts c where c.status='pending_review'),
      'open_tasks',(select count(*) from active_tasks t),
      'aging_putaway',(select count(*) from tasks t where t.status in ('pending','assigned','in_progress') and t.task_type='putaway' and t.created_at<now()-interval '24 hours'),
      'open_picks',(select count(*) from tasks t where t.status in ('pending','assigned','in_progress') and t.task_type='pick')
    ) metrics
  ),
  drill_rows as materialized (
    -- Contributions share the same scoped source rows used by the KPI totals.
    select i.id::text key,'product'::text kind,i.id record_id,i.sku reference,i.name label,
      null::text warehouse,null::date as day,i.state status,i.state segment,1::numeric amount,null::numeric base,
      concat('On hand: ',i.on_hand,' · Usable: ',i.usable,' · Reorder point: ',i.threshold) detail
    from inventory i where p_metric='active_products'
      or (p_metric='low_stock_skus' and i.state='low') or (p_metric='stockout_skus' and i.state='out')
    union all
    select s.lot_id::text||':'||coalesce(s.warehouse_id::text,'unassigned'),'lot',s.lot_id,s.lot_number,
      concat(p.sku,' · ',p.name),coalesce(w.name,'Needs Location Review'),s.expiration_date,
      case when s.restricted then 'restricted' else 'usable' end,coalesce(s.warehouse_id::text,'unassigned'),
      case when p_metric='inventory_value' then s.units*s.cost_at_receipt else s.units end,null,
      concat('Units: ',s.units,' · Receipt unit cost: ',s.cost_at_receipt)
    from scoped_stock s join products p on p.id=s.product_id and p.tenant_id=tid
    left join locations_in_scope w on w.id=s.warehouse_id
    where p_metric in ('inventory_value','units_in_stock')
      or (p_metric='restricted_units' and s.restricted)
      or (p_metric='expiring_units' and not s.restricted and s.expiration_date between today and today+30)
    union all
    select r.order_id::text||':'||r.product_id::text,'order',r.order_id,o.order_number,
      concat(p.sku,' · ',p.name),null,(r.reserved_at at time zone zone)::date,'reserved',null,r.quantity,null,null
    from order_reservations r join sales_orders o on o.tenant_id=tid and o.id=r.order_id
    join products p on p.tenant_id=tid and p.id=r.product_id
    where p_metric='committed_units' and r.tenant_id=tid
    union all
    select s.id::text,'order',s.id,s.order_number,coalesce(c.name,'Unassigned customer'),null,
      case when p_metric in ('orders_shipped','shipped_on_time') then s.ship_date else s.day end,
      s.status::text,s.age_band,
      case p_metric when 'order_value' then s.value when 'open_order_units' then s.remaining
        when 'fill_rate' then s.ordered-s.remaining
        when 'shipped_on_time' then (s.ship_date<=s.day+2)::int else 1 end,
      case p_metric when 'fill_rate' then s.ordered when 'shipped_on_time' then 1 end,
      concat('Units ordered: ',s.ordered,' · Units open: ',s.remaining)
    from sales s left join customers c on c.id=s.customer_id and c.tenant_id=tid
    where (p_metric in ('orders_received','order_value') and s.status not in ('draft','cancelled'))
      or (p_metric='fill_rate' and s.status not in ('draft','cancelled','externally_fulfilled'))
      or (p_metric in ('open_orders','open_order_units') and s.status in ('confirmed','picking'))
      or (p_metric='aging_orders' and s.status in ('confirmed','picking') and s.age_band='over_48')
      or (p_metric='orders_shipped' and s.status='shipped')
      or (p_metric='shipped_on_time' and s.status='shipped' and s.ship_date>=s.day)
    union all
    select s.id::text,'shipment',s.order_id,o.order_number,coalesce(c.name,'Unassigned customer'),null,s.day,
      'shipped',null,case when p_metric='units_shipped' then s.units else 1 end,null,
      concat('Units: ',s.units,case when s.tracking_number is not null then ' · Tracking: '||s.tracking_number else '' end)
    from posted s join sales_orders o on o.id=s.order_id and o.tenant_id=tid
    left join customers c on c.id=o.customer_id and c.tenant_id=tid
    where p_metric in ('shipments_posted','units_shipped')
    union all
    select s.id::text,'shipment',s.order_id,o.order_number,coalesce(c.name,'Unassigned customer'),null,s.day,
      'first shipment',null,s.hours,1,s.tracking_number
    from first_ship s join sales_orders o on o.id=s.order_id and o.tenant_id=tid
    left join customers c on c.id=o.customer_id and c.tenant_id=tid where p_metric='shipment_hours'
    union all
    select f.kind||':'||f.id::text,'exception',f.id,f.reference,f.order_number,null,
      (f.tracking_updated_at at time zone zone)::date,f.delivery_status,null,1,null,f.kind
    from carrier_issues f where p_metric='carrier_exceptions'
    union all
    select p.id::text,'purchase',p.id,p.po_number,coalesce(s.name,'Unassigned supplier'),w.name,
      case when p_metric='purchase_order_value' then p.order_date else p.expected_date end,
      p.status::text,coalesce(p.supplier_id::text,'unassigned'),
      case when p_metric='purchase_order_value' then coalesce(p.total_amount,0)
        when p_metric='units_on_order' then p.remaining else 1 end,null,concat('Units still due: ',p.remaining)
    from purchases p left join suppliers s on s.id=p.supplier_id and s.tenant_id=tid
    left join locations_in_scope w on w.id=p.location_id
    where (p_metric='purchase_order_value' and p.status not in ('draft','cancelled','pending_approval'))
      or (p_metric in ('purchase_orders_open','units_on_order') and p.status in ('approved','sent','partial'))
      or (p_metric='late_purchase_orders' and p.status in ('approved','sent','partial')
        and p.expected_date<today and p.remaining>0)
      or (p_metric='purchase_approvals' and p.status='pending_approval')
    union all
    select m.id::text,case when m.lot_id is not null then 'lot' else 'product' end,coalesce(m.lot_id,m.product_id),
      coalesce(m.reference_number,p.sku),concat(p.sku,' · ',p.name),w.name,m.day,'received',null,m.quantity,null,null
    from receipts m join products p on p.id=m.product_id and p.tenant_id=tid
    left join locations_in_scope w on w.id::text=m.location_key where p_metric='units_received'
    union all
    select d.request_id::text||':'||d.po_line_id::text,'purchase',d.po_id,d.po_number,coalesce(p.sku,'Receiving line'),
      w.name,d.day,'damaged',null,d.damaged_quantity,null,d.lot_number
    from damage_lines d left join po_lines l on l.id=d.po_line_id and l.tenant_id=tid
    left join products p on p.id=l.product_id and p.tenant_id=tid
    left join locations_in_scope w on w.id=d.location_id where p_metric='receiving_damaged'
    union all
    select c.id::text,'count',c.id,c.count_number,'Count document',w.name,
      case when p_metric in ('overdue_counts','awaiting_review') then c.planned_date else c.day end,c.status::text,null,
      case p_metric when 'count_accuracy' then c.matched when 'count_variance_units' then c.variance else 1 end,
      case when p_metric='count_accuracy' then c.checked end,
      concat('Counted lines: ',c.checked,' · Matching lines: ',c.matched)
    from counts c left join locations_in_scope w on w.id=c.location_id
    where (p_metric in ('counts_approved','count_accuracy','count_variance_units') and c.status='approved')
      or (p_metric='overdue_counts' and c.status in ('planned','in_progress','pending_review') and c.planned_date<today)
      or (p_metric='awaiting_review' and c.status='pending_review')
    union all
    select t.id::text,'task',t.id,t.title,replace(t.task_type::text,'_',' '),w.name,
      case when p_metric in ('tasks_completed','task_minutes') then t.day else (t.created_at at time zone zone)::date end,
      t.status::text,t.task_type::text,case when p_metric='task_minutes' then t.minutes else 1 end,
      case when p_metric='task_minutes' then 1 end,concat('Priority: ',t.priority)
    from tasks t left join locations_in_scope w on w.id=t.location_id
    where (p_metric='tasks_completed' and t.status='completed')
      or (p_metric='task_minutes' and t.status='completed' and t.minutes is not null)
      or (t.status in ('pending','assigned','in_progress') and
        (p_metric='open_tasks' or (p_metric='open_picks' and t.task_type='pick')
          or (p_metric='aging_putaway' and t.task_type='putaway' and t.created_at<now()-interval '24 hours')))
  ), filtered_drill as materialized (
    select r.* from drill_rows r
    where (p_segment is null or r.segment=p_segment)
      and (coalesce(trim(p_search),'')='' or strpos(lower(concat_ws(' ',r.reference,r.label,r.warehouse,r.status,r.detail)),lower(trim(p_search)))>0)
      and (p_metric not in (
        'orders_received','orders_shipped','units_shipped','order_value','shipments_posted','shipment_hours','fill_rate',
        'shipped_on_time','purchase_order_value','units_received','receiving_damaged','counts_approved','count_accuracy',
        'count_variance_units','tasks_completed','task_minutes'
      ) or r.day between scope_start and scope_end)
  )
  select case when p_metric is not null then jsonb_build_object(
    'total',(select count(*) from filtered_drill),
    'value',(select case
      when p_metric in ('fill_rate','shipped_on_time','count_accuracy') then round(100*sum(d.amount)/nullif(sum(d.base),0),1)
      when p_metric in ('task_minutes','shipment_hours') then round(avg(d.amount),1)
      else coalesce(sum(d.amount),0) end from filtered_drill d),
    'rows',coalesce((select jsonb_agg(to_jsonb(page)) from (
      select d.key,d.kind,d.record_id,d.reference,d.label,d.warehouse,d.day,d.status,d.amount,d.base,d.detail
      from filtered_drill d order by d.day desc nulls last,d.reference,d.key
      limit 40 offset p_offset
    ) page),'[]'::jsonb)
  ) else jsonb_build_object(
    'start',first_day,'end',today,'previous_start',previous_day,'previous_end',first_day-1,'time_zone',zone,'currency',currency,
    'metrics',(select n.metrics from now_metrics n)||(select m.metrics from period_metrics m where m.name='current'),
    'previous',(select m.metrics from period_metrics m where m.name='previous'),
    'trend',coalesce((select jsonb_agg(to_jsonb(g) order by g.day) from trends g where g.day>=first_day),'[]'::jsonb),
    'prior_trend',coalesce((select jsonb_agg(to_jsonb(g) order by g.day) from trends g where g.day<first_day),'[]'::jsonb),
    'stock_mix',coalesce((select jsonb_agg(to_jsonb(b) order by b.value desc,b.key) from (
      select i.state key,count(*) value from inventory i group by i.state) b),'[]'::jsonb),
    'order_aging',coalesce((select jsonb_agg(to_jsonb(b) order by b.key) from (
      select a.age_band key,count(*) value from active_sales a group by a.age_band) b),'[]'::jsonb),
    'inbound_by_supplier',coalesce((select jsonb_agg(to_jsonb(b) order by b.value desc,b.key) from (
      select coalesce(p.supplier_id::text,'unassigned') key,coalesce(s.name,'Unassigned supplier') label,sum(p.remaining) value
      from open_purchases p left join suppliers s on s.id=p.supplier_id and s.tenant_id=tid
      group by 1,2 having sum(p.remaining)>0 order by value desc,key limit 8) b),'[]'::jsonb),
    'task_mix',coalesce((select jsonb_agg(to_jsonb(b) order by b.value desc,b.key) from (
      select t.task_type::text key,count(*) value from active_tasks t group by t.task_type) b),'[]'::jsonb),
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
  ) end into result;
  return result;
end $$;

-- Preserve the existing report endpoint. Charts and drill-downs use its scoped facts.
create or replace function public.suite_analytics_report(p_days integer default 30,p_location uuid default null) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
  select public.suite_analytics_explore(p_days,p_location)
$$;

revoke all on function public.suite_analytics_explore(integer,uuid,text,boolean,date,date,text,text,integer)
  from public,anon,authenticated;
grant execute on function public.suite_analytics_explore(integer,uuid,text,boolean,date,date,text,text,integer) to authenticated;

commit;
