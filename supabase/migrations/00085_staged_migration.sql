begin;

create table public.warehouse_upgrade_flags (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  feature text not null check (feature in ('staged_migration','developer_api','academy_training','three_pl')),
  primary key (tenant_id,feature)
);
alter table public.warehouse_upgrade_flags enable row level security;
revoke all on public.warehouse_upgrade_flags from public,anon,authenticated;

create function public.warehouse_upgrade_enabled(p_feature text) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
  select exists(select 1 from warehouse_upgrade_flags where tenant_id=public.get_tenant_id() and feature=p_feature)
$$;
revoke all on function public.warehouse_upgrade_enabled(text) from public,anon;
grant execute on function public.warehouse_upgrade_enabled(text) to authenticated;

create table public.migration_batches (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  id uuid not null,
  kind text not null check (kind in ('products','opening','customers','suppliers','sales_orders','purchase_orders')),
  location_id uuid,
  status text not null default 'staged' check (status in ('staged','approved','applied','discarded')),
  source_hash text not null,
  mapping jsonb not null,
  rows jsonb not null,
  normalized jsonb not null,
  errors jsonb not null,
  reference_snapshot jsonb not null,
  reconciliation jsonb not null,
  created_by uuid not null,
  approved_by uuid,
  applied_by uuid,
  approved_at timestamptz,
  applied_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (tenant_id,id)
);
alter table public.migration_batches enable row level security;
revoke all on public.migration_batches from public,anon,authenticated;
grant select (tenant_id,id,kind,location_id,status,mapping,errors,reconciliation,created_by,approved_by,applied_by,approved_at,applied_at,created_at)
  on public.migration_batches to authenticated;
create policy migration_batch_review on public.migration_batches for select to authenticated
  using (tenant_id=public.get_tenant_id() and public.get_user_role() in ('admin','manager')
    and public.warehouse_upgrade_enabled('staged_migration'));
create index migration_batch_history on public.migration_batches(tenant_id,created_at desc);

create function invexiqs_internal.require_migration_review(p_admin boolean) returns uuid
language plpgsql security invoker set search_path=public,pg_temp as $$
declare tid uuid:=public.require_warehouse_manager();
begin
  if not public.warehouse_upgrade_enabled('staged_migration') then raise exception 'Staged migration is disabled' using errcode='42501'; end if;
  if p_admin and public.get_user_role() is distinct from 'admin'::user_role then
    raise exception 'Administrator approval required' using errcode='42501';
  end if;
  return tid;
end $$;

create function invexiqs_internal.migration_reference_snapshot(p_tenant uuid,p_warehouse uuid,p_kind text,p_rows jsonb)
returns jsonb language sql stable set search_path=public,pg_temp as $$
  with source as materialized (select value row from jsonb_array_elements(p_rows)),
  chosen_products as (
    select p.id,p.sku,p.cost,p.unit_of_measure,p.is_archived,p.is_lot_tracked,p.is_serial_tracked
    from products p where p.tenant_id=p_tenant and p.sku in (select s.row->>'sku' from source s)
  )
  select jsonb_build_object(
    'products',(select jsonb_agg(to_jsonb(p) order by p.id) from chosen_products p),
    'warehouse',(select to_jsonb(w) from (select id,name,is_active from locations where tenant_id=p_tenant and id=p_warehouse) w),
    'bins',(select jsonb_agg(to_jsonb(b) order by b.id) from
      (select id,bin_code,is_active from bins where tenant_id=p_tenant and location_id=p_warehouse
        and bin_code in (select s.row->>'bin' from source s)) b),
    'lots',(select jsonb_agg(to_jsonb(l) order by l.id) from
      (select id,product_id,lot_number,quantity_on_hand,cost_at_receipt from lots where tenant_id=p_tenant
        and p_kind='opening' and (location_id=p_warehouse or location_id is null)
        and product_id in (select id from chosen_products)) l),
    'units',(select jsonb_agg(to_jsonb(u) order by u.id) from
      (select id,product_id,uom_name,conversion_factor,is_orderable,allow_fractional from product_uom_conversions
        where tenant_id=p_tenant and p_kind='opening'
          and product_id in (select id from chosen_products) and lower(uom_name) in (select lower(s.row->>'unit') from source s)) u),
    'contacts',(select jsonb_agg(to_jsonb(c) order by c.id) from (
      select id,name,is_archived from customers where tenant_id=p_tenant and p_kind in ('customers','sales_orders')
        and lower(name) in (select lower(coalesce(s.row->>'party',s.row->>'name')) from source s)
      union all
      select id,name,is_archived from suppliers where tenant_id=p_tenant and p_kind in ('suppliers','purchase_orders')
        and lower(name) in (select lower(coalesce(s.row->>'party',s.row->>'name')) from source s)
    ) c),
    'orders',(select jsonb_agg(to_jsonb(o) order by o.id) from (
      select id,order_number,status::text from sales_orders where tenant_id=p_tenant and p_kind='sales_orders'
        and lower(order_number) in (select lower(s.row->>'order_number') from source s)
      union all
      select id,po_number,status::text from purchase_orders where tenant_id=p_tenant and p_kind='purchase_orders'
        and lower(po_number) in (select lower(s.row->>'order_number') from source s)
    ) o)
  )
$$;

create function invexiqs_internal.apply_migration_rows(p_id uuid,p_warehouse uuid,p_kind text,p_rows jsonb)
returns integer language plpgsql set search_path=public,pg_temp as $$
begin
  if p_kind in ('customers','suppliers') then return public.import_setup_contacts(p_id,p_kind,p_rows); end if;
  if p_kind in ('sales_orders','purchase_orders') then return public.import_cutover_order_drafts(p_id,p_kind,p_rows); end if;
  return public.import_setup_inventory(p_id,p_warehouse,p_rows,p_kind);
end $$;

create function public.stage_migration_batch(p_id uuid,p_kind text,p_warehouse uuid,p_rows jsonb,p_mapping jsonb,p_errors jsonb,p_source_hash text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_migration_review(false);
  previous migration_batches; originals jsonb:=p_rows; normalized jsonb:='[]'; issues jsonb:=p_errors;
  source_valued boolean:=true; source_value numeric:=0; target_value numeric:=0; base_units bigint:=0;
  row_item jsonb; row_number bigint; prod products; pack_id uuid; pack_snapshot jsonb; qty numeric; unit_cost numeric;
  estimate jsonb;
begin
  if p_id is null or p_kind is null or p_kind not in ('products','opening','customers','suppliers','sales_orders','purchase_orders')
    or p_source_hash is null or p_source_hash !~ '^[a-f0-9]{64}$'
    or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>250
    or jsonb_typeof(p_errors) is distinct from 'array' or jsonb_array_length(p_errors)>1000
    or jsonb_typeof(p_mapping) is distinct from 'object'
    or octet_length(p_rows::text)+octet_length(p_errors::text)+octet_length(p_mapping::text)>524288 then
    raise exception 'Invalid staged import';
  end if;
  perform pg_advisory_xact_lock(hashtext(tid::text||p_id::text));
  select * into previous from migration_batches where tenant_id=tid and id=p_id;
  if found then
    if previous.source_hash<>p_source_hash or previous.kind<>p_kind or previous.location_id is distinct from p_warehouse
      or previous.mapping<>p_mapping or (previous.status in ('staged','approved') and previous.rows<>p_rows) then
      raise exception 'This migration identifier is already in use';
    end if;
    return jsonb_build_object('id',p_id,'errors',previous.errors,'reconciliation',previous.reconciliation,'status',previous.status);
  end if;
  if jsonb_array_length(p_rows)=0 then issues:=issues||jsonb_build_array('The file has no importable rows.'); end if;

  if p_kind='opening' then
    for row_item,row_number in select value,ordinality+1 from jsonb_array_elements(p_rows) with ordinality loop
      pack_snapshot:=null;
      select * into prod from products where tenant_id=tid and sku=row_item->>'sku' and not is_archived;
      if not found then issues:=issues||jsonb_build_array('Row '||row_number||': active SKU not found.'); continue; end if;
      if prod.is_serial_tracked then issues:=issues||jsonb_build_array('Row '||row_number||': receive serialized stock with each serial number.'); end if;
      if not exists(select 1 from bins b join locations w on w.id=b.location_id and w.tenant_id=tid
          where b.tenant_id=tid and b.location_id=p_warehouse and b.bin_code=trim(row_item->>'bin') and b.is_active and w.is_active) then
        issues:=issues||jsonb_build_array('Row '||row_number||': choose an active bin in the selected warehouse.');
      end if;
      if prod.is_lot_tracked and nullif(trim(row_item->>'lot'),'') is null then
        issues:=issues||jsonb_build_array('Row '||row_number||': lot number required.');
      end if;
      begin
        if nullif(row_item->>'unit','') is not null then
          select u.id into strict pack_id from product_uom_conversions u where u.tenant_id=tid and u.product_id=prod.id
            and lower(trim(u.uom_name))=lower(trim(row_item->>'unit'));
          pack_snapshot:=invexiqs_internal.resolve_stock_package(tid,prod.id,pack_id,row_item->>'entered_quantity',
            (row_item->>'factor')::numeric,'purchase');
          qty:=(pack_snapshot->>'stock_quantity')::numeric;
        else
          if (row_item->>'quantity') is null or (row_item->>'quantity') !~ '^[0-9]{1,10}$' then raise exception 'Invalid quantity'; end if;
          qty:=(row_item->>'quantity')::numeric;
        end if;
        if qty not between 1 and 2147483647 then raise exception 'Invalid quantity'; end if;
        unit_cost:=nullif(row_item->>'source_cost','')::numeric;
        if unit_cost is null then source_valued:=false;
        elsif unit_cost<0 or unit_cost>=100000000 or unit_cost<>round(unit_cost,4) then
          issues:=issues||jsonb_build_array('Row '||row_number||': source cost needs up to four decimal places.');
        else
          source_value:=source_value+unit_cost*coalesce((pack_snapshot->>'quantity')::numeric,qty);
          if unit_cost is distinct from coalesce(prod.cost,0)*coalesce((pack_snapshot->>'factor')::numeric,1) then
            issues:=issues||jsonb_build_array('Row '||row_number||': source cost differs from the normalized catalog cost.');
          end if;
        end if;
        target_value:=target_value+qty*coalesce(prod.cost,0);
        base_units:=base_units+qty::bigint;
        normalized:=normalized||jsonb_build_array(row_item||jsonb_build_object('quantity',qty::integer,'package_snapshot',pack_snapshot));
      exception when others then
        issues:=issues||jsonb_build_array('Row '||row_number||': review quantity, unit, factor and cost.');
      end;
    end loop;
  else normalized:=p_rows;
  end if;

  if jsonb_array_length(issues)=0 then
    -- Run the canonical import inside a savepoint. Raise on success so staging never posts stock or jobs.
    begin
      perform invexiqs_internal.apply_migration_rows(p_id,p_warehouse,p_kind,normalized);
      raise exception using errcode='ZI001', message='Preview only';
    exception when sqlstate 'ZI001' then null;
      when others then issues:=issues||jsonb_build_array(case when sqlstate in ('P0001','22007','22008') then sqlerrm else 'The inventory or catalog changed. Review the source and try again.' end);
    end;
  end if;

  estimate:=jsonb_build_object('rows',jsonb_array_length(originals),'stock_units',case when p_kind='opening' then base_units end,
    'source_value',case when p_kind='opening' and source_valued then source_value end,
    'target_value',case when p_kind='opening' then target_value end,
    'cost_source',case when p_kind='opening' then case when source_valued then 'provided' else 'unavailable' end end);
  insert into migration_batches(tenant_id,id,kind,location_id,source_hash,mapping,rows,normalized,errors,reference_snapshot,reconciliation,created_by)
    values(tid,p_id,p_kind,p_warehouse,p_source_hash,p_mapping,originals,normalized,issues,
      invexiqs_internal.migration_reference_snapshot(tid,p_warehouse,p_kind,originals),estimate,auth.uid());
  return jsonb_build_object('id',p_id,'errors',issues,'reconciliation',estimate,'status','staged');
end $$;

create function public.advance_migration_batch(p_id uuid,p_action text,p_confirm_missing_cost boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_migration_review(p_action is distinct from 'discard');
  batch migration_batches; posted integer; packages jsonb;
begin
  select * into batch from migration_batches where tenant_id=tid and id=p_id for update;
  if not found then raise exception 'Migration batch not found' using errcode='P0002'; end if;
  if p_action='discard' and batch.status in ('staged','approved','discarded') then
    update migration_batches set status='discarded',rows='[]',normalized='[]',reference_snapshot='{}'
    where tenant_id=tid and id=p_id;
    return jsonb_build_object('status','discarded');
  end if;
  if p_action='commit' and batch.status='applied' then
    return jsonb_build_object('status','applied','reconciliation',batch.reconciliation);
  end if;
  if jsonb_array_length(batch.errors)>0 or (p_action='approve' and batch.status<>'staged')
    or (p_action='commit' and batch.status<>'approved') or coalesce(p_action,'') not in ('approve','commit') then
    raise exception 'Review a valid staged batch before approval and posting';
  end if;
  perform 1 from products p where p.tenant_id=tid and p.sku in
    (select value->>'sku' from jsonb_array_elements(batch.rows)) order by p.id for share;
  if invexiqs_internal.migration_reference_snapshot(tid,batch.location_id,batch.kind,batch.rows) is distinct from batch.reference_snapshot then
    raise exception 'Warehouse records have changed. Stage a fresh preview before posting';
  end if;

  if p_action='approve' then
    if batch.reconciliation->>'cost_source'='unavailable' and not coalesce(p_confirm_missing_cost,false) then
      raise exception 'Acknowledge that source valuation is unavailable';
    end if;
    update migration_batches set status='approved',approved_by=auth.uid(),approved_at=now(),
      reconciliation=reconciliation||jsonb_build_object('missing_cost_acknowledged',coalesce(p_confirm_missing_cost,false))
    where tenant_id=tid and id=p_id returning * into batch;
  else
    posted:=invexiqs_internal.apply_migration_rows(p_id,batch.location_id,batch.kind,batch.normalized);
    select jsonb_agg(value->'package_snapshot') into packages
    from jsonb_array_elements(batch.normalized) where jsonb_typeof(value->'package_snapshot')='object';
    if packages is not null then
      insert into inventory_package_postings(tenant_id,request_id,operation,actor_id,inputs,units,result)
        values(tid,p_id,'opening',auth.uid(),jsonb_build_object('migration_id',p_id),packages,jsonb_build_object('posted',posted));
    end if;
    update migration_batches set status='applied',applied_by=auth.uid(),applied_at=now(),rows='[]',normalized='[]',reference_snapshot='{}',
      reconciliation=reconciliation||jsonb_build_object('posted',posted)
    where tenant_id=tid and id=p_id returning * into batch;
  end if;
  return jsonb_build_object('status',batch.status,'reconciliation',batch.reconciliation);
end $$;

revoke all on function public.stage_migration_batch(uuid,text,uuid,jsonb,jsonb,jsonb,text),
  public.advance_migration_batch(uuid,text,boolean) from public,anon;
grant execute on function public.stage_migration_batch(uuid,text,uuid,jsonb,jsonb,jsonb,text),
  public.advance_migration_batch(uuid,text,boolean) to authenticated;

commit;
