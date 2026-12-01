begin;

alter table public.product_uom_conversions
  add column sku_alias text,
  add column package_price numeric(12,4),
  add column allow_fractional boolean not null default false,
  add constraint valid_package_factor check (
    conversion_factor>0 and conversion_factor<100000000 and (not coalesce(is_default,false) or conversion_factor=1)
  ) not valid,
  add constraint valid_package_price check (package_price>=0 and package_price<100000000);

create index package_code_lookup on public.product_uom_conversions (tenant_id,lower(trim(barcode)))
  where barcode is not null;
create index package_alias_lookup on public.product_uom_conversions (tenant_id,lower(trim(sku_alias)))
  where sku_alias is not null;

create policy package_manager_insert on public.product_uom_conversions as restrictive for insert to authenticated
  with check (public.get_user_role() in ('admin','manager'));
create policy package_manager_update on public.product_uom_conversions as restrictive for update to authenticated
  using (public.get_user_role() in ('admin','manager')) with check (public.get_user_role() in ('admin','manager'));
create policy package_manager_delete on public.product_uom_conversions as restrictive for delete to authenticated
  using (public.get_user_role() in ('admin','manager'));

create function invexiqs_internal.guard_package_configuration() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not exists(select 1 from products p where p.id=new.product_id and p.tenant_id=new.tenant_id) then
    raise exception 'Product does not belong to this warehouse';
  end if;
  if length(trim(new.uom_name)) not between 1 and 40
    or length(trim(new.barcode))>100 or length(trim(new.sku_alias))>100 then
    raise exception 'Enter a unit name and valid package identifiers';
  end if;
  new.uom_name:=trim(new.uom_name);
  new.barcode:=nullif(trim(new.barcode),'');
  new.sku_alias:=nullif(trim(new.sku_alias),'');
  perform pg_advisory_xact_lock(hashtext('warehouse-package-catalog:'||new.tenant_id::text));
  if exists(select 1 from product_uom_conversions u where u.tenant_id=new.tenant_id and u.id<>new.id and
    ((u.product_id=new.product_id and (lower(trim(u.uom_name))=lower(new.uom_name) or (u.is_default and new.is_default)))
      or lower(trim(u.barcode)) in (lower(new.barcode),lower(new.sku_alias))
      or lower(trim(u.sku_alias)) in (lower(new.barcode),lower(new.sku_alias)))) then
    raise exception 'Unit name, base unit or package identifier is already assigned';
  end if;
  if exists(select 1 from products p where p.tenant_id=new.tenant_id
    and lower(trim(p.sku)) in (lower(new.barcode),lower(new.sku_alias))) then
    raise exception 'Package identifier matches an existing product SKU';
  end if;
  return new;
end $$;

create trigger package_configuration_guard before insert or update on public.product_uom_conversions
for each row execute function invexiqs_internal.guard_package_configuration();

create function invexiqs_internal.guard_stock_unit() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if lower(trim(old.unit_of_measure)) is distinct from lower(trim(new.unit_of_measure)) and
    (exists(select 1 from lots where product_id=old.id and tenant_id=old.tenant_id)
     or exists(select 1 from stock_movements where product_id=old.id and tenant_id=old.tenant_id)
     or exists(select 1 from po_lines where product_id=old.id and tenant_id=old.tenant_id)
     or exists(select 1 from sales_order_lines where product_id=old.id and tenant_id=old.tenant_id)) then
    raise exception 'The stock unit is fixed once this product has inventory or order history';
  end if;
  return new;
end $$;
create trigger product_stock_unit_guard before update of unit_of_measure on public.products
for each row execute function invexiqs_internal.guard_stock_unit();

create table public.inventory_package_postings (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  request_id uuid not null,
  operation text not null check (operation in ('receive','ship','opening')),
  actor_id uuid not null,
  inputs jsonb not null,
  units jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id,request_id)
);
alter table public.inventory_package_postings enable row level security;
revoke all on public.inventory_package_postings from public,anon,authenticated;
grant select on public.inventory_package_postings to authenticated;
create policy warehouse_package_postings_read on public.inventory_package_postings for select to authenticated
  using (tenant_id=public.get_tenant_id() and public.get_user_role() in ('admin','manager'));

create function invexiqs_internal.resolve_stock_package(
  p_tenant uuid,p_product uuid,p_unit uuid,p_quantity text,p_factor numeric,p_usage text
) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare pack product_uom_conversions; entered numeric; units numeric; stock_unit text;
begin
  if p_quantity is null or p_quantity !~ '^[0-9]{1,10}(\.[0-9]{1,4})?$' then
    raise exception 'Enter a positive quantity with up to four decimal places';
  end if;
  select p.unit_of_measure into stock_unit from products p
   where p.id=p_product and p.tenant_id=p_tenant and not p.is_archived for share;
  if not found then raise exception 'Active product required'; end if;
  select * into pack from product_uom_conversions
  where id=p_unit and tenant_id=p_tenant and product_id=p_product
    and case when p_usage='purchase' then is_orderable when p_usage='ship' then is_sellable else false end
  for share;
  if not found or pack.conversion_factor<=0 or pack.conversion_factor>=100000000
    or pack.conversion_factor is distinct from p_factor then
    raise exception '%',case when p_usage='purchase'
      then 'The receiving unit has changed. Refresh and confirm the conversion'
      else 'The selling unit has changed. Refresh and confirm the conversion' end;
  end if;
  entered:=p_quantity::numeric;
  units:=entered*pack.conversion_factor;
  if entered<=0 or (not pack.allow_fractional and entered<>trunc(entered))
    or units<>trunc(units) or units not between 1 and 2147483647 then
    raise exception 'The package quantity must convert to a positive whole number of stock units';
  end if;
  return jsonb_build_object('product_id',p_product,'conversion_id',p_unit,'unit',pack.uom_name,
    'quantity',entered,'factor',pack.conversion_factor,'stock_unit',stock_unit,'stock_quantity',units::integer);
end $$;

create or replace function public.receive_pack_units(
  p_request uuid,p_receipt jsonb,p_bin uuid,p_conversion uuid,p_expected_factor numeric
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_warehouse_manager(); prior inventory_package_postings;
  inputs jsonb:=jsonb_build_object('receipt',p_receipt,'bin',p_bin,'conversion',p_conversion,'factor',p_expected_factor);
  units jsonb; receipt jsonb; posted jsonb; cost numeric; base_cost numeric; old_op text;
begin
  if p_request is null or jsonb_typeof(p_receipt) is distinct from 'object' then raise exception 'Receipt information required'; end if;
  perform pg_advisory_xact_lock(hashtext(tid::text||p_request::text));
  select * into prior from inventory_package_postings where tenant_id=tid and request_id=p_request;
  if found then
    if prior.operation<>'receive' or prior.inputs<>inputs then raise exception 'Receipt request has already been used'; end if;
    return prior.result;
  end if;
  select o.operation,o.result into old_op,posted from inventory_operations o where tenant_id=tid and request_id=p_request;
  if found then
    if old_op not in ('receive','receive-to-bin') then raise exception 'Receipt request has already been used'; end if;
    return jsonb_build_object('lot_id',posted->>'lot_id');
  end if;

  units:=invexiqs_internal.resolve_stock_package(tid,(p_receipt->>'product_id')::uuid,
    p_conversion,p_receipt->>'quantity',p_expected_factor,'purchase');
  if coalesce(p_receipt->>'cost_basis','stock') not in ('stock','package') then raise exception 'Select a receipt cost basis'; end if;
  cost:=coalesce((p_receipt->>'cost_at_receipt')::numeric,0);
  base_cost:=case when p_receipt->>'cost_basis'='package' then cost/p_expected_factor else cost end;
  if cost<0 or cost>=100000000 or base_cost<0 or base_cost>=100000000
    or base_cost<>round(base_cost,4)
    or (p_receipt->>'cost_basis'='package' and round(base_cost,4)*p_expected_factor<>cost) then
    raise exception 'The package cost cannot be represented exactly at the current four-decimal stock cost precision';
  end if;
  units:=units||jsonb_build_object('entered_cost',cost,'cost_basis',coalesce(p_receipt->>'cost_basis','stock'),
    'stock_unit_cost',base_cost);
  receipt:=p_receipt||jsonb_build_object('quantity',units->'stock_quantity','cost_at_receipt',base_cost);
  if p_bin is not null then posted:=public.receive_inventory_to_bin(p_request,receipt,p_bin);
  else posted:=public.receive_inventory(p_request,receipt); end if;
  posted:=posted||jsonb_build_object('stock_quantity',units->'stock_quantity');
  insert into inventory_package_postings(tenant_id,request_id,operation,actor_id,inputs,units,result)
    values(tid,p_request,'receive',auth.uid(),inputs,jsonb_build_array(units),posted);
  return posted;
end $$;

create function public.ship_with_packages(p_request uuid,p_shipment jsonb,p_partial boolean)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_warehouse_manager(); prior inventory_package_postings;
  snapshot jsonb; snapshots jsonb:='[]'; line jsonb; pkg jsonb; posted jsonb; item bigint;
  order_id uuid:=nullif(p_shipment->>'order_id','')::uuid; remaining integer; order_state order_status;
  inputs jsonb:=jsonb_build_object('shipment',p_shipment,'partial',p_partial);
begin
  if p_request is null or p_partial is null or jsonb_typeof(p_shipment->'lines') is distinct from 'array' then
    raise exception 'Shipment lines required';
  end if;
  if jsonb_array_length(p_shipment->'lines') not between 1 and 100 then raise exception 'Ship 1–100 lines'; end if;
  perform pg_advisory_xact_lock(hashtext(tid::text||p_request::text));
  select * into prior from inventory_package_postings where tenant_id=tid and request_id=p_request;
  if found then
    if prior.operation<>'ship' or prior.inputs<>inputs then raise exception 'Shipment request has already been used'; end if;
    return prior.result;
  end if;
  if exists(select 1 from inventory_operations where tenant_id=tid and request_id=p_request) then
    raise exception 'Shipment request has already been used';
  end if;
  if order_id is not null then
    select status into order_state from sales_orders where id=order_id and tenant_id=tid for update;
    if not found or order_state not in ('confirmed','picking') then raise exception 'An open order is required'; end if;
  end if;

  for line,item in select value,ordinality from jsonb_array_elements(p_shipment->'lines') with ordinality loop
    pkg:=line->'package';
    if jsonb_typeof(pkg) is distinct from 'object' then continue; end if;
    snapshot:=invexiqs_internal.resolve_stock_package(tid,(line->>'product_id')::uuid,(pkg->>'conversion_id')::uuid,
      pkg->>'quantity',(pkg->>'factor')::numeric,'ship');
    if snapshot->>'stock_quantity' is distinct from line->>'quantity' then raise exception 'Review the shipment package quantity'; end if;
    if order_id is not null then
      select l.quantity_ordered-l.quantity_shipped into remaining from sales_order_lines l
      where l.id=(line->>'id')::uuid and l.order_id=ship_with_packages.order_id and l.tenant_id=tid
        and l.product_id=(line->>'product_id')::uuid for update;
      if not found or remaining<(snapshot->>'stock_quantity')::integer
        or (not p_partial and remaining is distinct from (snapshot->>'stock_quantity')::integer)
        or (p_partial and (p_shipment->'order_quantities'->>(line->>'id')) is distinct from snapshot->>'stock_quantity') then
        raise exception 'The order balance has changed. Review the shipment package quantity';
      end if;
    end if;
    snapshots:=snapshots||jsonb_build_array(snapshot||jsonb_build_object('line',item,'order_line_id',line->'id'));
  end loop;
  if jsonb_array_length(snapshots)=0 then raise exception 'A shipment package is required'; end if;
  if p_partial then posted:=public.ship_order_quantities(p_request,p_shipment);
  else posted:=public.ship_inventory(p_request,p_shipment); end if;
  insert into inventory_package_postings(tenant_id,request_id,operation,actor_id,inputs,units,result)
    values(tid,p_request,'ship',auth.uid(),inputs,snapshots,posted);
  return posted;
end $$;

create function public.resolve_warehouse_item_code(p_code text)
returns table(product_id uuid,sku text,packaging text,stock_units numeric)
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_inventory_access(); code text:=lower(trim(p_code)); matches jsonb;
begin
  if length(code) not between 1 and 100 then return; end if;
  select jsonb_agg(to_jsonb(candidates)) into matches from (
    select p.id item,p.sku code,null::text unit,1::numeric factor from products p
    where p.tenant_id=tid and not p.is_archived and lower(trim(p.sku))=code
    union all
    select p.id,p.sku,u.uom_name,u.conversion_factor from product_uom_conversions u
    join products p on p.id=u.product_id and p.tenant_id=u.tenant_id and not p.is_archived
    where u.tenant_id=tid and u.conversion_factor>0 and u.conversion_factor<100000000
      and (lower(trim(u.barcode))=code or lower(trim(u.sku_alias))=code)
  ) candidates;
  if jsonb_array_length(matches)>1 then raise exception 'More than one product or pack uses this code'; end if;
  return query select (value->>'item')::uuid,value->>'code',value->>'unit',(value->>'factor')::numeric
  from jsonb_array_elements(coalesce(matches,'[]'));
end $$;

revoke all on function public.resolve_warehouse_item_code(text),public.ship_with_packages(uuid,jsonb,boolean) from public,anon;
grant execute on function public.resolve_warehouse_item_code(text),public.ship_with_packages(uuid,jsonb,boolean) to authenticated;

commit;
