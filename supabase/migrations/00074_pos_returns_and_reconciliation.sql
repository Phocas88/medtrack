begin;

create table public.pos_register_operators (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  register_id uuid not null references public.pos_registers(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  primary key(register_id,user_id)
);
create index pos_register_operators_user_idx on public.pos_register_operators(tenant_id,user_id);
alter table public.pos_register_operators enable row level security;
revoke all on public.pos_register_operators from public,anon,authenticated;
grant select on public.pos_register_operators to authenticated;
create policy pos_register_operators_read on public.pos_register_operators for select to authenticated
  using (tenant_id=(select public.get_tenant_id()) and (select public.suite_has_access('pos')));
create trigger enforce_tenant_relations before insert or update on public.pos_register_operators
  for each row execute function public.enforce_tenant_relations();

create function public.pos_can_use_register(p_register uuid) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
  select exists(select 1 from users u join pos_registers r on r.tenant_id=u.tenant_id and r.id=p_register
    where u.id=auth.uid() and u.is_active and u.access_level is distinct from 'scanner_only' and r.is_active
      and public.suite_workspace_available(u.tenant_id,'pos')
      and (u.role in ('admin','manager') or exists(select 1 from pos_register_operators a
        where a.tenant_id=u.tenant_id and a.user_id=u.id and a.register_id=r.id)))
$$;
create function public.pos_has_assigned_register() returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
  select exists(select 1 from pos_register_operators a where a.tenant_id=public.get_tenant_id() and a.user_id=auth.uid()
    and public.pos_can_use_register(a.register_id))
$$;
create function public.accessible_pos_registers()
returns table(id uuid,name text,shift_id uuid,terminal_connected boolean,livemode boolean)
language sql stable security definer set search_path=public,pg_temp as $$
  select r.id,r.name,s.id,t.register_id is not null,t.livemode
  from pos_registers r left join pos_register_shifts s on s.register_id=r.id and s.tenant_id=r.tenant_id and s.closed_at is null
  left join pos_terminal_credentials t on t.tenant_id=r.tenant_id and t.register_id=r.id
  where r.tenant_id=public.get_tenant_id() and public.pos_can_use_register(r.id) order by r.name
$$;
create function public.set_pos_register_operator(p_register uuid,p_user uuid,p_allow boolean) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('pos');
begin
  if public.get_user_role() is distinct from 'admin' then raise exception 'Administrator required'; end if;
  if not exists(select 1 from pos_registers where id=p_register and tenant_id=tid) then raise exception 'Register unavailable'; end if;
  if p_allow then
    if not exists(select 1 from users where id=p_user and tenant_id=tid and is_active and role='staff'
      and access_level is distinct from 'scanner_only') then raise exception 'Choose an eligible staff user'; end if;
    insert into pos_register_operators values(tid,p_register,p_user) on conflict do nothing;
  else delete from pos_register_operators where tenant_id=tid and register_id=p_register and user_id=p_user;
  end if;
end $$;

create function public.pos_search_products(p_search text,p_limit integer default 12)
returns table(id uuid,sku text,name text,price numeric,original_price numeric)
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.get_tenant_id(); term text:=left(trim(p_search),100);
begin
  if tid is null or not (public.pos_has_assigned_register() or (
    public.get_user_role() in ('admin','manager') and public.tenant_has_access()
    and exists(select 1 from users where users.id=auth.uid() and access_level is distinct from 'scanner_only')
  )) then raise exception 'Register permission required'; end if;
  if coalesce(term,'')='' then return; end if;
  return query select p.id,p.sku,p.name,coalesce(deal.sale_price,p.price),p.price
    from products p left join lateral (
      select min(d.sale_price) sale_price from promotions d where d.tenant_id=tid and d.product_id=p.id
        and d.status='active' and d.start_date<=current_date and d.end_date>=current_date
    ) deal on true
    where p.tenant_id=tid and not p.is_archived and (strpos(lower(p.sku),lower(term))>0 or strpos(lower(p.name),lower(term))>0 or strpos(lower(coalesce(p.category,'')),lower(term))>0)
    order by (lower(p.sku)=lower(term)) desc nulls last,p.name,p.id limit greatest(1,least(p_limit,25));
end $$;

create function public.ship_inventory_for_operator(tid uuid,p_request_id uuid,p_shipment jsonb) returns jsonb
language plpgsql set search_path=public,pg_temp as $$
declare result jsonb; oid uuid; sid uuid; customer uuid; line jsonb; qty integer; remaining integer; take_qty integer;
  lot lots; binrow bin_inventory; bin_remaining integer; serialrow record; serial_count integer; ordernum text; prod_id uuid; existing_order sales_orders; existing_id uuid; order_lines jsonb; scanned_serials jsonb; serial_tracked boolean; item record;
  warehouse uuid:=nullif(p_shipment->>'location_id','')::uuid; lot_capacity bigint;
begin
  if warehouse is not null and not exists(select 1 from locations where id=warehouse and tenant_id=tid and is_active) then
    raise exception 'Warehouse is not available';
  end if;
  perform pg_advisory_xact_lock(hashtext(tid::text||p_request_id::text));
  select o.result into result from inventory_operations o where o.tenant_id=tid and request_id=p_request_id and operation='ship';
  if result is not null then return result; end if;
  existing_id:=nullif(p_shipment->>'order_id','')::uuid;
  if existing_id is not null then
    select * into existing_order from sales_orders where id=existing_id and tenant_id=tid for update;
    if not found then raise exception 'Order not found'; end if;
    if existing_order.status='shipped' then
      select id into sid from shipments where order_id=existing_order.id and tenant_id=tid order by created_at limit 1;
      return jsonb_build_object('order_id',existing_order.id,'shipment_id',sid,'order_number',existing_order.order_number);
    end if;
    if existing_order.status not in ('confirmed','picking') then raise exception 'Order must be confirmed before shipping'; end if;
    oid:=existing_order.id; customer:=existing_order.customer_id; ordernum:=existing_order.order_number;
    select jsonb_agg(jsonb_build_object('product_id',product_id,'quantity',quantity_ordered-coalesce(quantity_shipped,0),'unit_price',unit_price))
      into order_lines from sales_order_lines where order_id=oid and tenant_id=tid and quantity_ordered>coalesce(quantity_shipped,0);
    update sales_orders set status='shipped',ship_date=coalesce(nullif(p_shipment->>'ship_date','')::date,current_date) where id=oid;
  else
    customer:=(p_shipment->>'customer_id')::uuid; order_lines:=p_shipment->'lines';
    ordernum:='SO-'||p_request_id::text;
    insert into sales_orders(tenant_id,order_number,customer_id,status,ship_date,notes,created_by)
      values(tid,ordernum,customer,'shipped',coalesce(nullif(p_shipment->>'ship_date','')::date,current_date),p_shipment->>'notes',auth.uid()) returning id into oid;
  end if;
  if not exists(select 1 from customers where id=customer and tenant_id=tid and not is_archived) then raise exception 'Customer not found'; end if;
  if jsonb_typeof(order_lines) is distinct from 'array' or jsonb_array_length(order_lines)=0 then raise exception 'Order lines required'; end if;
  insert into shipments(tenant_id,order_id,customer_id,shipped_by,tracking_number,notes)
    values(tid,oid,customer,auth.uid(),nullif(p_shipment->>'tracking_number',''),p_shipment->>'notes') returning id into sid;
  if p_shipment ? 'cartons' then
    perform public.save_shipment_cartons(tid,sid,order_lines,p_shipment->'cartons',p_shipment->>'tracking_number');
  end if;
  -- Check all demand, including duplicate order lines for a SKU, before reducing stock.
  for item in select (value->>'product_id')::uuid as id,sum((value->>'quantity')::integer) as qty
    from jsonb_array_elements(order_lines) group by 1 order by 1
  loop
    perform pg_advisory_xact_lock(hashtext(tid::text||item.id::text));
    if exists(select 1 from public.product_shipping_balance(tid,item.id,existing_id) b
      where b.reserved_other>0 and b.on_hand-b.reserved_other<item.qty)
      then raise exception 'Shipment would consume stock reserved for another order'; end if;
  end loop;
  -- Stable product order avoids deadlocks when concurrent orders overlap.
  for line in select value from jsonb_array_elements(order_lines) order by value->>'product_id' loop
    prod_id:=(line->>'product_id')::uuid; qty:=(line->>'quantity')::integer;
    if qty is null or qty<=0 or coalesce((line->>'unit_price')::numeric,0)<0 then raise exception 'Invalid order line'; end if;
    if not exists(select 1 from products where id=prod_id and tenant_id=tid and not is_archived) then raise exception 'Product not found'; end if;
    select is_serial_tracked into serial_tracked from products where id=prod_id and tenant_id=tid;
    if serial_tracked then
      scanned_serials:=p_shipment->'serial_numbers'->(prod_id::text);
      if jsonb_typeof(scanned_serials) is distinct from 'array' then raise exception 'Scan one serial number per shipped unit'; end if;
      if jsonb_array_length(scanned_serials)<>qty or (select count(distinct value) from jsonb_array_elements_text(scanned_serials))<>qty then raise exception 'Scan one unique serial number per shipped unit'; end if;
      if exists(select 1 from jsonb_array_elements_text(scanned_serials) s where not exists(select 1 from serial_numbers n where n.tenant_id=tid and n.product_id=prod_id and n.serial_number=s.value and not n.is_shipped)) then raise exception 'Scanned serial is unavailable'; end if;
    end if;
    if existing_id is null then
      insert into sales_order_lines(tenant_id,order_id,product_id,quantity_ordered,quantity_shipped,unit_price)
        values(tid,oid,prod_id,qty,qty,coalesce((line->>'unit_price')::numeric,0));
    end if;
    remaining:=qty;
    for lot in select l.* from lots l where l.tenant_id=tid and l.product_id=prod_id and l.status='active' and l.quantity_on_hand>0
      and (l.expiration_date is null or l.expiration_date>=current_date)
      and not exists(select 1 from quarantine_holds h where h.lot_id=l.id and h.status in ('held','rejected'))
      order by
        case when (select stock_rotation from products where id=prod_id and tenant_id=tid) = 'FEFO' then l.expiration_date end nulls last,
        case when (select stock_rotation from products where id=prod_id and tenant_id=tid) = 'LIFO' then l.received_date end desc nulls last,
        case when (select stock_rotation from products where id=prod_id and tenant_id=tid) <> 'LIFO' then l.received_date end nulls last,
        l.id for update
    loop
      exit when remaining=0;
      if warehouse is not null then
        perform 1 from bin_inventory where tenant_id=tid and lot_id=lot.id order by id for update;
        select coalesce(sum(i.quantity) filter(where b.location_id=warehouse and b.is_active),0)
          + case when lot.location_id=warehouse then greatest(lot.quantity_on_hand-coalesce(sum(i.quantity),0),0) else 0 end
          into lot_capacity
          from bin_inventory i join bins b on b.id=i.bin_id and b.tenant_id=i.tenant_id
          where i.tenant_id=tid and i.lot_id=lot.id and i.product_id=prod_id
          having coalesce(sum(i.quantity),0)<=lot.quantity_on_hand;
        if lot_capacity is null or lot_capacity<=0 then continue; end if;
      else
        lot_capacity:=lot.quantity_on_hand;
      end if;
      take_qty:=least(remaining,lot_capacity);
      if serial_tracked then
        select count(*) into serial_count from serial_numbers n where n.tenant_id=tid and n.product_id=prod_id and n.lot_id=lot.id and not n.is_shipped and n.serial_number in (select value from jsonb_array_elements_text(scanned_serials));
        take_qty:=least(take_qty,serial_count);
        if take_qty=0 then continue; end if;
      end if;
      update lots set quantity_on_hand=quantity_on_hand-take_qty,status=case when quantity_on_hand=take_qty then 'depleted'::lot_status else status end where id=lot.id;
      insert into shipment_lines(tenant_id,shipment_id,product_id,lot_id,quantity) values(tid,sid,prod_id,lot.id,take_qty);
      insert into stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number,report_location_id)
        values(tid,prod_id,lot.id,auth.uid(),-take_qty,'ship','Order shipped',ordernum,warehouse);
      bin_remaining:=take_qty;
      for binrow in select * from bin_inventory where tenant_id=tid and lot_id=lot.id and product_id=prod_id and quantity>0
        and (warehouse is null or exists(select 1 from bins b where b.id=bin_id and b.tenant_id=tid and b.location_id=warehouse and b.is_active))
        order by id for update loop
        exit when bin_remaining=0;
        update bin_inventory set quantity=quantity-least(bin_remaining,binrow.quantity) where id=binrow.id;
        bin_remaining:=bin_remaining-least(bin_remaining,binrow.quantity);
      end loop;
      if serial_tracked then
        serial_count:=0;
        for serialrow in select id from serial_numbers where tenant_id=tid and product_id=prod_id and lot_id=lot.id and not is_shipped and serial_number in (select value from jsonb_array_elements_text(scanned_serials)) order by serial_number limit take_qty for update loop
          update serial_numbers set is_shipped=true,shipped_at=now(),shipment_id=sid where id=serialrow.id;
          serial_count:=serial_count+1;
        end loop;
        if serial_count<>take_qty then raise exception 'Missing serial numbers'; end if;
      end if;
      remaining:=remaining-take_qty;
    end loop;
    if remaining<>0 then raise exception 'Insufficient available stock'; end if;
  end loop;
  if existing_id is not null then update sales_order_lines set quantity_shipped=quantity_ordered where order_id=oid and tenant_id=tid; end if;
  if existing_id is not null then delete from order_reservations where order_id=existing_id and tenant_id=tid; end if;
  result:=jsonb_build_object('order_id',oid,'shipment_id',sid,'order_number',ordernum);
  insert into inventory_operations values(tid,p_request_id,'ship',result,now());
  return result;
end $$;

create or replace function public.ship_inventory(p_request_id uuid,p_shipment jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  return public.ship_inventory_for_operator(public.require_warehouse_manager(),p_request_id,p_shipment);
end $$;

create or replace function public.post_pos_sale(p_tenant uuid,p_request uuid,p_quote jsonb,p_customer text,p_tendered numeric,
  p_method text,p_shift uuid,p_location uuid) returns jsonb
language plpgsql set search_path=public,pg_temp as $$
declare sale pos_sales; customerid uuid; shipped jsonb; amount numeric:=(p_quote->>'total')::numeric;
begin
  if p_request is null then raise exception 'Request ID required'; end if;
  perform pg_advisory_xact_lock(hashtext(p_tenant::text||p_request::text));
  select * into sale from pos_sales where tenant_id=p_tenant and request_id=p_request;
  if found then
    if row(sale.payment_method,sale.shift_id) is distinct from row(p_method,p_shift) then
      raise exception 'This request was used by a different checkout';
    end if;
    return public.pos_sale_result(sale);
  end if;
  if p_tendered is null or p_tendered<amount then raise exception 'Insufficient payment amount'; end if;
  if p_method='cash' and exists(select 1 from pos_card_attempts where tenant_id=p_tenant and id=p_request) then
    raise exception 'Resolve the card transaction before accepting cash';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_tenant::text||':pos-walk-in'));
  select id into customerid from customers where tenant_id=p_tenant and name='POS walk-in' and not is_archived order by created_at limit 1;
  if customerid is null then insert into customers(tenant_id,name) values(p_tenant,'POS walk-in') returning id into customerid; end if;
  shipped:=public.ship_inventory_for_operator(p_tenant,gen_random_uuid(),jsonb_build_object('customer_id',customerid,'lines',p_quote->'lines',
    'location_id',p_location,'notes',initcap(p_method)||' POS sale: '||left(coalesce(p_customer,'Walk-in'),200)));
  insert into pos_sales(tenant_id,request_id,order_id,items,total,tax,tendered,change,created_by,shift_id,payment_method)
    values(p_tenant,p_request,(shipped->>'order_id')::uuid,p_quote->'items',amount,(p_quote->>'tax')::numeric,
      p_tendered,p_tendered-amount,auth.uid(),p_shift,p_method) returning * into sale;
  return public.pos_sale_result(sale);
end $$;

create or replace function public.post_register_cash_sale(p_shift uuid,p_request_id uuid,p_items jsonb,p_customer_name text,p_discount numeric,p_tendered numeric)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.get_tenant_id(); shift pos_register_shifts; location uuid; sale pos_sales;
begin
  select * into sale from pos_sales where tenant_id=tid and request_id=p_request_id and shift_id=p_shift and payment_method='cash';
  if found then
    if not exists(select 1 from pos_register_shifts s where s.id=p_shift and s.tenant_id=tid
      and public.pos_can_use_register(s.register_id)) then raise exception 'Register permission required'; end if;
    return public.pos_sale_result(sale);
  end if;
  select * into shift from pos_register_shifts where id=p_shift and tenant_id=tid and closed_at is null for update;
  if not found then raise exception 'Open a register shift before accepting payment'; end if;
  if not public.pos_can_use_register(shift.register_id) then raise exception 'Register permission required'; end if;
  if public.get_user_role()='staff' and (p_discount<>0 or exists(
    select 1 from jsonb_array_elements(p_items) i where coalesce((i->>'discount')::numeric,0)<>0
  )) then raise exception 'A manager must apply discounts'; end if;
  select location_id into location from pos_registers where id=shift.register_id and tenant_id=tid and is_active;
  if location is null then raise exception 'Register is not available'; end if;
  return public.post_pos_sale(tid,p_request_id,public.pos_checkout_quote(tid,p_items,p_discount),
    p_customer_name,p_tendered,'cash',shift.id,location);
end $$;

create or replace function public.begin_pos_card_attempt(p_shift uuid,p_request uuid,p_items jsonb,p_customer text,p_discount numeric)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.get_tenant_id(); shift pos_register_shifts; attempt pos_card_attempts; quote jsonb; curr text;
  warehouse uuid; line record; capacity numeric;
begin
  if p_request is null then raise exception 'Request ID required'; end if;
  select * into shift from pos_register_shifts where id=p_shift and tenant_id=tid and closed_at is null for update;
  if not found then raise exception 'Open a register shift before accepting payment'; end if;
  if not public.pos_can_use_register(shift.register_id) then raise exception 'Register permission required'; end if;
  if public.get_user_role()='staff' and (p_discount<>0 or exists(
    select 1 from jsonb_array_elements(p_items) i where coalesce((i->>'discount')::numeric,0)<>0
  )) then raise exception 'A manager must apply discounts'; end if;
  select location_id into warehouse from pos_registers where id=shift.register_id and tenant_id=tid and is_active;
  if warehouse is null or not exists(select 1 from locations where id=warehouse and tenant_id=tid and is_active) then
    raise exception 'Register store or warehouse is unavailable';
  end if;
  if not exists(select 1 from pos_terminal_credentials where register_id=shift.register_id and tenant_id=tid) then
    raise exception 'Connect a Stripe Terminal reader to this register';
  end if;
  select * into attempt from pos_card_attempts where tenant_id=tid and shift_id=p_shift and id=p_request;
  if found then return attempt.id; end if;
  if exists(select 1 from pos_card_attempts where register_id=shift.register_id and status in ('pending','paid','paid_review','refund_pending')) then
    raise exception 'Resolve the existing card transaction at this register';
  end if;
  perform pg_advisory_xact_lock(hashtext(tid::text||p_request::text));
  if exists(select 1 from pos_sales where tenant_id=tid and request_id=p_request) then raise exception 'This checkout already posted'; end if;
  quote:=public.pos_checkout_quote(tid,p_items,p_discount);
  select lower(coalesce(settings->>'currency','USD')) into curr from tenants where id=tid;
  if curr not in ('usd','cad','gbp','aud','nzd','eur') or (quote->>'total')::numeric not between 0.50 and 999999.99 then
    raise exception 'This currency or amount is unavailable for Terminal checkout';
  end if;
  for line in select l.product_id,sum(l.quantity) quantity
    from jsonb_to_recordset(quote->'lines') l(product_id uuid,quantity integer) group by l.product_id loop
    select coalesce(sum(stock.available),0) into capacity from lots l
    cross join lateral (
      select case when coalesce(sum(i.quantity),0)<=l.quantity_on_hand then
        coalesce(sum(i.quantity) filter(where b.location_id=warehouse and b.is_active),0)
        + case when l.location_id=warehouse then l.quantity_on_hand-coalesce(sum(i.quantity),0) else 0 end
        else 0 end available
      from bin_inventory i join bins b on b.id=i.bin_id and b.tenant_id=i.tenant_id
      where i.tenant_id=tid and i.lot_id=l.id and i.product_id=l.product_id
    ) stock
    where l.tenant_id=tid and l.product_id=line.product_id and l.status='active' and l.quantity_on_hand>0
      and (l.expiration_date is null or l.expiration_date>=current_date)
      and not exists(select 1 from quarantine_holds h where h.tenant_id=tid and h.lot_id=l.id and h.status in ('held','rejected'));
    if capacity<line.quantity or not exists(select 1 from public.product_shipping_balance(tid,line.product_id,null) b
      where b.on_hand-b.reserved_other>=line.quantity) then raise exception 'Insufficient stock at this register location'; end if;
  end loop;
  insert into pos_card_attempts(id,tenant_id,shift_id,register_id,customer_name,quote,currency)
    values(p_request,tid,p_shift,shift.register_id,left(p_customer,200),quote,curr);
  return p_request;
end $$;

create or replace function public.complete_pos_card_sale(p_request uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.get_tenant_id(); attempt pos_card_attempts; site uuid; sale pos_sales; receipt jsonb;
begin
  select * into attempt from pos_card_attempts where tenant_id=tid and id=p_request for update;
  if not found then raise exception 'Card payment not found'; end if;
  if not public.pos_can_use_register(attempt.register_id)
    and not (public.get_user_role() in ('admin','manager') and public.tenant_has_access()
      and exists(select 1 from users where id=auth.uid() and access_level is distinct from 'scanner_only')) then
    raise exception 'Register permission required';
  end if;
  if attempt.status='posted' then
    select * into sale from pos_sales where tenant_id=tid and request_id=p_request;
    return jsonb_build_object('status','posted','receipt',public.pos_sale_result(sale));
  end if;
  if attempt.status not in ('paid','paid_review') then return jsonb_build_object('status',attempt.status); end if;
  begin
    select location_id into site from pos_registers where id=attempt.register_id and tenant_id=tid;
    if site is null then raise exception 'Register location is unavailable'; end if;
    receipt:=public.post_pos_sale(tid,p_request,attempt.quote,attempt.customer_name,(attempt.quote->>'total')::numeric,'card',attempt.shift_id,site);
    update pos_card_attempts set status='posted',failure=null where id=p_request;
  exception when raise_exception or data_exception or integrity_constraint_violation then
    update pos_card_attempts set status='paid_review',failure=case when sqlstate='P0001' then sqlerrm else 'Inventory posting needs review' end where id=p_request;
    return jsonb_build_object('status','paid_review','message','Card payment succeeded. Retry inventory posting or refund this payment from Register Operations.');
  end;
  return jsonb_build_object('status','posted','receipt',receipt);
end $$;
create table public.pos_sale_returns (
  id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  sale_id uuid not null references public.pos_sales(id),
  shift_id uuid not null references public.pos_register_shifts(id),
  replacement_sale_id uuid references public.pos_sales(id),
  payment_method text not null check(payment_method in ('cash','card')),
  amount numeric(12,2) not null check(amount>=0),
  lines jsonb not null,
  reason text not null check(length(trim(reason)) between 1 and 500),
  status text not null check(status in ('refunded','refund_due')),
  provider_refund_id text unique,
  created_by uuid not null references public.users(id),
  created_at timestamptz not null default now()
);
create index pos_sale_returns_sale_idx on public.pos_sale_returns(tenant_id,sale_id);
create index pos_sale_returns_shift_idx on public.pos_sale_returns(tenant_id,shift_id);
create table public.pos_cash_drawer_entries (
  id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  shift_id uuid not null references public.pos_register_shifts(id),
  amount numeric(12,2) not null check(amount<>0),
  reason text not null check(length(trim(reason)) between 1 and 250),
  recorded_by uuid not null references public.users(id),
  created_at timestamptz not null default now()
);
create index pos_cash_drawer_shift_idx on public.pos_cash_drawer_entries(tenant_id,shift_id);
create table public.pos_settlement_reviews (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  shift_id uuid primary key references public.pos_register_shifts(id),
  reference text not null check(length(trim(reference)) between 1 and 120),
  received numeric(14,2) not null,
  fees numeric(14,2) not null check(fees>=0),
  reviewed_by uuid not null references public.users(id),
  reviewed_at timestamptz not null default now()
);
do $$ declare tbl text; begin
  foreach tbl in array array['pos_sale_returns','pos_cash_drawer_entries','pos_settlement_reviews'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from public,anon,authenticated',tbl);
    execute format('grant select on public.%I to authenticated',tbl);
    execute format('create policy manager_read on public.%I for select to authenticated using
      (tenant_id=(select public.get_tenant_id()) and (select public.suite_has_access(''pos'')))',tbl);
    execute format('create trigger enforce_tenant_relations before insert or update on public.%I
      for each row execute function public.enforce_tenant_relations()',tbl);
  end loop;
end $$;
grant select on public.pos_sale_returns,public.pos_sales,public.pos_register_shifts to service_role;

create function public.record_pos_drawer_entry(p_id uuid,p_shift uuid,p_amount numeric,p_reason text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('pos');
begin
  perform 1 from pos_register_shifts where tenant_id=tid and id=p_shift and closed_at is null for update;
  if not found then raise exception 'Choose an open shift'; end if;
  insert into pos_cash_drawer_entries values(p_id,tid,p_shift,p_amount,trim(p_reason),auth.uid(),now())
    on conflict(id) do nothing;
end $$;

create function public.post_pos_return(p_id uuid,p_sale uuid,p_shift uuid,p_lines jsonb,p_reason text,
  p_replacement jsonb default null,p_tendered numeric default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('pos'); sale pos_sales; shift pos_register_shifts; receipt pos_sale_returns;
  site uuid; line record; lot lots; rline shipment_lines; allotted integer; amount_total numeric:=0; prior_total numeric;
  total_weight numeric; this_weight numeric; line_weight numeric; replacement_quote jsonb; replacement_id uuid; replacement_result jsonb;
begin
  select * into receipt from pos_sale_returns where tenant_id=tid and id=p_id;
  if found then return to_jsonb(receipt); end if;
  select * into shift from pos_register_shifts where tenant_id=tid and id=p_shift and closed_at is null for update;
  if not found then raise exception 'Choose an open register shift'; end if;
  select location_id into site from pos_registers where tenant_id=tid and id=shift.register_id and is_active;
  if site is null then raise exception 'Register unavailable'; end if;
  select * into sale from pos_sales where id=p_sale and tenant_id=tid for update;
  if not found or sale.shift_id is null then raise exception 'Choose a registered cash or card sale'; end if;
  if sale.payment_method='card' and p_replacement is not null then raise exception 'Refund the card sale and record the replacement as a separate sale'; end if;
  if sale.payment_method='card' and not exists(select 1 from pos_card_attempts where tenant_id=tid and id=sale.request_id
    and status='posted' and intent_id is not null) then raise exception 'Original card payment is unavailable'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 250
    or (select count(distinct value->>'shipment_line_id') from jsonb_array_elements(p_lines))<>jsonb_array_length(p_lines) then
    raise exception 'Select distinct lines from the original receipt';
  end if;
  select coalesce(sum(quantity_ordered*unit_price),0) into total_weight
    from sales_order_lines where tenant_id=tid and order_id=sale.order_id;
  for line in select l.* from jsonb_to_recordset(p_lines) l(shipment_line_id uuid,quantity integer,disposition text)
    order by l.shipment_line_id loop
    select sl.* into rline from shipment_lines sl join shipments s on s.id=sl.shipment_id and s.tenant_id=sl.tenant_id
      where sl.id=line.shipment_line_id and sl.tenant_id=tid and s.order_id=sale.order_id;
    if not found then raise exception 'Return line must come from the original receipt'; end if;
    select coalesce(sum(l.quantity),0) into allotted from pos_sale_returns pr
      cross join lateral jsonb_to_recordset(pr.lines) l(shipment_line_id uuid,quantity integer)
      where pr.tenant_id=tid and pr.sale_id=p_sale and l.shipment_line_id=rline.id;
    if line.quantity is null or line.quantity not between 1 and rline.quantity-allotted
      or line.disposition is null or line.disposition not in ('restock','quarantine','discard') then
      raise exception 'Return quantity or inspection disposition is invalid';
    end if;
    select * into lot from lots where tenant_id=tid and id=rline.lot_id for update;
    if not found then raise exception 'Original shipment lot unavailable'; end if;
    select coalesce(sum(quantity_ordered*unit_price)/nullif(sum(quantity_ordered),0),0) into line_weight
      from sales_order_lines where tenant_id=tid and order_id=sale.order_id and product_id=rline.product_id;
    this_weight:=line_weight*line.quantity;
    amount_total:=amount_total+coalesce(sale.total*this_weight/nullif(total_weight,0),0);
    if line.disposition<>'discard' then
      -- A separate inspection lot keeps store-level quantities and quarantine scoped to this return.
      insert into lots(tenant_id,product_id,lot_number,quantity_on_hand,expiration_date,supplier_id,cost_at_receipt,location_id,status,notes)
        values(tid,lot.product_id,'POSRET-'||p_id::text||'-'||rline.id::text,line.quantity,lot.expiration_date,
          lot.supplier_id,lot.cost_at_receipt,site,case when lot.expiration_date<current_date then 'expired'::lot_status else 'active'::lot_status end,
          'Returned from '||lot.lot_number) returning * into lot;
      if line.disposition='quarantine' then
        insert into quarantine_holds(tenant_id,lot_id,product_id,quantity,reason,held_by)
          values(tid,lot.id,lot.product_id,line.quantity,trim(p_reason),auth.uid());
      end if;
    end if;
    insert into stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number)
      values(tid,lot.product_id,lot.id,auth.uid(),case when line.disposition='discard' then 0 else line.quantity end,
        'return','POS return '||line.disposition,p_id::text);
  end loop;
  select coalesce(sum(amount),0) into prior_total from pos_sale_returns where tenant_id=tid and sale_id=p_sale;
  amount_total:=least(sale.total-prior_total,round(amount_total,2));
  if (select coalesce(sum(sl.quantity),0) from shipment_lines sl join shipments s on s.id=sl.shipment_id and s.tenant_id=sl.tenant_id
    where sl.tenant_id=tid and s.order_id=sale.order_id
  )=(select coalesce(sum(l.quantity),0) from pos_sale_returns pr cross join lateral jsonb_to_recordset(pr.lines) l(quantity integer)
      where pr.tenant_id=tid and pr.sale_id=p_sale)+(select sum(l.quantity) from jsonb_to_recordset(p_lines) l(quantity integer)) then
    amount_total:=sale.total-prior_total;
  end if;
  if p_replacement is not null then
    replacement_quote:=public.pos_checkout_quote(tid,p_replacement,0);
    if p_tendered is null or p_tendered<0 then raise exception 'Enter cash received for the exchange'; end if;
    replacement_id:=gen_random_uuid();
    replacement_result:=public.post_pos_sale(tid,replacement_id,replacement_quote,'Receipt exchange',p_tendered+amount_total,'cash',shift.id,site);
    select id into replacement_id from pos_sales where tenant_id=tid and request_id=replacement_id;
  end if;
  insert into pos_sale_returns(id,tenant_id,sale_id,shift_id,replacement_sale_id,payment_method,amount,lines,reason,status,created_by)
    values(p_id,tid,p_sale,p_shift,replacement_id,sale.payment_method,amount_total,p_lines,trim(p_reason),
      case when sale.payment_method='card' and amount_total>0 then 'refund_due' else 'refunded' end,auth.uid()) returning * into receipt;
  return to_jsonb(receipt)||jsonb_build_object('exchange_receipt',replacement_result);
end $$;

create function public.finish_pos_sale_refund(p_tenant uuid,p_id uuid,p_refund text,p_paid boolean) returns void
language sql security definer set search_path=public,pg_temp as $$
  update pos_sale_returns set provider_refund_id=p_refund,status=case when p_paid then 'refunded' else 'refund_due' end
  where tenant_id=p_tenant and id=p_id and status='refund_due' and payment_method='card'
    and (provider_refund_id is null or provider_refund_id=p_refund)
$$;

create function public.pos_return_receipt(p_sale uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('saleId',ps.id,'reference','POS-'||ps.request_id::text,'payment',ps.payment_method,
   'lines',coalesce((select jsonb_agg(jsonb_build_object('id',sl.id,'sku',p.sku,'lot',l.lot_number,
     'quantity',sl.quantity-coalesce(used.quantity,0)) order by p.sku,l.lot_number,sl.id)
     from shipment_lines sl join shipments s on s.id=sl.shipment_id and s.tenant_id=sl.tenant_id
     join products p on p.id=sl.product_id and p.tenant_id=sl.tenant_id join lots l on l.id=sl.lot_id and l.tenant_id=sl.tenant_id
     left join lateral (
       select sum(x.quantity) quantity from pos_sale_returns r cross join lateral jsonb_to_recordset(r.lines) x(shipment_line_id uuid,quantity integer)
        where r.tenant_id=ps.tenant_id and r.sale_id=ps.id and x.shipment_line_id=sl.id
     ) used on true where s.order_id=ps.order_id and sl.tenant_id=ps.tenant_id),'[]'))
 from pos_sales ps where ps.id=p_sale and ps.tenant_id=public.require_suite_access('pos')
$$;

create function public.pos_shift_totals(p_tenant uuid,p_shift uuid) returns jsonb
language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('cash_sales',s.cash,'card_sales',s.card,'cash_refunds',r.cash,'card_refunds',r.card,
   'card_refunds_due',r.due,'drawer_adjustments',d.total)
 from lateral(select coalesce(sum(total) filter(where payment_method='cash'),0) cash,
   coalesce(sum(total) filter(where payment_method='card'),0) card
   from pos_sales where tenant_id=p_tenant and shift_id=p_shift) s
 cross join lateral(select coalesce(sum(amount) filter(where payment_method='cash'),0) cash,
   coalesce(sum(amount) filter(where payment_method='card' and status='refunded'),0) card,
   coalesce(sum(amount) filter(where status='refund_due'),0) due from pos_sale_returns where tenant_id=p_tenant and shift_id=p_shift) r
 cross join lateral(select coalesce(sum(amount),0) total from pos_cash_drawer_entries where tenant_id=p_tenant and shift_id=p_shift) d
$$;
create or replace function public.close_pos_shift(p_shift uuid,p_count numeric,p_notes text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('pos'); shift pos_register_shifts; expected numeric; sums jsonb;
begin
  select * into shift from pos_register_shifts where id=p_shift and tenant_id=tid for update;
  if not found then raise exception 'Register shift not found'; end if;
  if shift.closed_at is not null then return to_jsonb(shift); end if;
  if p_count is null or p_count<0 then raise exception 'Enter the cash counted in the drawer'; end if;
  if exists(select 1 from pos_card_attempts where shift_id=p_shift and status in ('pending','paid','paid_review','refund_pending')) then
    raise exception 'Resolve pending card payments before closing this shift';
  end if;
  sums:=public.pos_shift_totals(tid,p_shift);
  expected:=shift.opening_cash+(sums->>'cash_sales')::numeric-(sums->>'cash_refunds')::numeric+(sums->>'drawer_adjustments')::numeric;
  update pos_register_shifts set closed_at=now(),closed_by=auth.uid(),counted_cash=p_count,expected_cash=expected,
    variance=round(p_count,2)-expected,notes=nullif(trim(p_notes),'') where id=p_shift returning * into shift;
  return to_jsonb(shift);
end $$;

create function public.pos_reconciliation() returns setof jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object('shift_id',s.id,'register_id',s.register_id,'closed_at',s.closed_at,
    'expected_cash',s.expected_cash,'counted_cash',s.counted_cash,'cash_variance',s.variance,'reference',p.reference,
    'settled_net',p.received,'fees',p.fees)||public.pos_shift_totals(s.tenant_id,s.id)
  from pos_register_shifts s left join pos_settlement_reviews p on p.shift_id=s.id and p.tenant_id=s.tenant_id
  where s.tenant_id=public.require_suite_access('pos') and s.closed_at is not null
  order by s.closed_at desc limit 100
$$;
create function public.record_pos_settlement(p_shift uuid,p_received numeric,p_fees numeric,p_reference text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('pos');
begin
  if not exists(select 1 from pos_register_shifts where tenant_id=tid and id=p_shift and closed_at is not null) then
    raise exception 'Close the shift first';
  end if;
  if exists(select 1 from pos_sale_returns where tenant_id=tid and shift_id=p_shift and status='refund_due') then
    raise exception 'Resolve outstanding card refunds before reconciliation';
  end if;
  insert into pos_settlement_reviews(tenant_id,shift_id,received,fees,reference,reviewed_by)
    values(tid,p_shift,p_received,p_fees,trim(p_reference),auth.uid())
    on conflict(shift_id) do update set received=excluded.received,fees=excluded.fees,reference=excluded.reference,
      reviewed_by=excluded.reviewed_by,reviewed_at=now() where pos_settlement_reviews.tenant_id=tid;
end $$;

revoke all on function public.pos_can_use_register(uuid),public.pos_has_assigned_register(),public.accessible_pos_registers(),
  public.set_pos_register_operator(uuid,uuid,boolean),public.pos_search_products(text,integer),
  public.ship_inventory_for_operator(uuid,uuid,jsonb),public.record_pos_drawer_entry(uuid,uuid,numeric,text),
  public.post_pos_return(uuid,uuid,uuid,jsonb,text,jsonb,numeric),public.pos_return_receipt(uuid),
  public.finish_pos_sale_refund(uuid,uuid,text,boolean),public.pos_shift_totals(uuid,uuid),
  public.pos_reconciliation(),public.record_pos_settlement(uuid,numeric,numeric,text) from public,anon,authenticated;
grant execute on function public.pos_can_use_register(uuid),public.pos_has_assigned_register(),public.accessible_pos_registers(),
  public.set_pos_register_operator(uuid,uuid,boolean),public.pos_search_products(text,integer),
  public.record_pos_drawer_entry(uuid,uuid,numeric,text),public.post_pos_return(uuid,uuid,uuid,jsonb,text,jsonb,numeric),
  public.pos_return_receipt(uuid),public.pos_reconciliation(),public.record_pos_settlement(uuid,numeric,numeric,text) to authenticated;
grant execute on function public.finish_pos_sale_refund(uuid,uuid,text,boolean) to service_role;
commit;
