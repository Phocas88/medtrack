begin;

create table public.freight_ltl_carriers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check(length(trim(name)) between 1 and 80),
  provider_account_id text not null check(provider_account_id~'^se-[0-9]+$'),
  encrypted_credentials text not null,
  test_mode boolean not null default true,
  unique(tenant_id,provider_account_id,test_mode)
);
create index freight_ltl_carriers_tenant_idx on public.freight_ltl_carriers(tenant_id);
create table public.freight_ltl_quotes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  load_id uuid not null references public.freight_loads(id),
  carrier_id uuid not null references public.freight_ltl_carriers(id),
  provider_quote_id uuid not null unique,
  carrier_name text not null,
  service_name text,
  amount numeric(13,2) not null check(amount>=0),
  currency text not null check(currency~'^[A-Z]{3}$'),
  delivery_days integer,
  shipment jsonb not null,
  load_signature jsonb not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index freight_ltl_quotes_load_idx on public.freight_ltl_quotes(tenant_id,load_id,created_at desc);
create table public.freight_ltl_bookings (
  load_id uuid primary key references public.freight_loads(id),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  quote_id uuid not null unique references public.freight_ltl_quotes(id),
  claim_id uuid not null default gen_random_uuid(),
  status text not null check(status in ('booking','booked','review','failed')),
  provider_shipment_id text check(provider_shipment_id~'^se-[0-9]+$'),
  confirmation text,
  pro_number text,
  error text,
  created_by uuid not null references public.users(id),
  created_at timestamptz not null default now()
);
create table public.freight_proof_of_delivery (
  load_id uuid primary key references public.freight_loads(id),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  signed_by text not null check(length(trim(signed_by)) between 1 and 120),
  delivered_at timestamptz not null,
  carrier_reference text not null check(length(trim(carrier_reference)) between 1 and 120),
  document_id uuid references public.documents(id),
  recorded_by uuid not null references public.users(id),
  created_at timestamptz not null default now()
);

do $$ declare tbl text; begin
  foreach tbl in array array['freight_ltl_carriers','freight_ltl_quotes','freight_ltl_bookings','freight_proof_of_delivery'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from public,anon,authenticated',tbl);
    execute format('create policy freight_manager_read on public.%I for select to authenticated using
      (tenant_id=(select public.get_tenant_id()) and (select public.suite_has_access(''shipping'')))',tbl);
    execute format('create trigger enforce_tenant_relations before insert or update on public.%I
      for each row execute function public.enforce_tenant_relations()',tbl);
  end loop;
end $$;
grant select,insert,update on public.freight_ltl_carriers to service_role;
grant select,insert on public.freight_ltl_quotes to service_role;
grant select,update,insert on public.freight_ltl_bookings to service_role;
grant select(id,tenant_id,name,provider_account_id,test_mode) on public.freight_ltl_carriers to authenticated;
grant select(id,tenant_id,load_id,carrier_id,carrier_name,service_name,amount,currency,delivery_days,shipment,expires_at,created_at) on public.freight_ltl_quotes to authenticated;
grant select(load_id,tenant_id,quote_id,status,confirmation,pro_number,provider_shipment_id,error,created_at) on public.freight_ltl_bookings to authenticated;
grant select on public.freight_proof_of_delivery to authenticated;

create function public.freight_load_signature(p_tenant uuid,p_load uuid) returns jsonb
language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('location',l.location_id,'destination',l.destination,'carrier',l.carrier,'equipment',l.equipment,
   'pickup',l.planned_pickup,
   'orders',(select array_agg(o.order_id order by o.order_id) from freight_load_orders o where o.tenant_id=l.tenant_id and o.load_id=l.id),
   'shipments',(select array_agg(s.shipment_id order by s.shipment_id) from freight_load_shipments s where s.tenant_id=l.tenant_id and s.load_id=l.id))
 from freight_loads l where l.tenant_id=p_tenant and l.id=p_load and l.status='planned' and l.equipment='ltl'
$$;

create function public.claim_freight_pickup(p_tenant uuid,p_quote uuid,p_user uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare quote freight_ltl_quotes; booking freight_ltl_bookings; load_state jsonb;
begin
  if not public.suite_workspace_available(p_tenant,'shipping') or not exists(select 1 from users u where u.id=p_user and u.tenant_id=p_tenant
    and u.is_active and u.role in ('admin','manager') and u.access_level is distinct from 'scanner_only') then raise exception 'Shipping add-on required'; end if;
  select * into quote from freight_ltl_quotes where tenant_id=p_tenant and id=p_quote;
  if not found then raise exception 'Freight quote unavailable'; end if;
  perform 1 from freight_loads where tenant_id=p_tenant and id=quote.load_id for update;
  select * into booking from freight_ltl_bookings where load_id=quote.load_id and tenant_id=p_tenant;
  if found and booking.status in ('booked','review','booking') then
    if booking.status='booking' and booking.created_at<now()-interval '3 minutes' then
      update freight_ltl_bookings set status='review',error='Carrier confirmation is uncertain. Verify the quote and pickup in ShipStation.' where load_id=booking.load_id returning * into booking;
    end if;
    return jsonb_build_object('status',booking.status,'confirmation',booking.confirmation);
  end if;
  load_state:=public.freight_load_signature(p_tenant,quote.load_id);
  if quote.expires_at<=now() or load_state is null or load_state is distinct from quote.load_signature then
    raise exception 'Get a new quote for the current load';
  end if;
  insert into freight_ltl_bookings(tenant_id,load_id,quote_id,status,created_by)
    values(p_tenant,quote.load_id,quote.id,'booking',p_user)
    on conflict(load_id) do update set quote_id=excluded.quote_id,status='booking',claim_id=gen_random_uuid(),
      error=null,confirmation=null,provider_shipment_id=null,pro_number=null,created_by=excluded.created_by,created_at=now()
    returning * into booking;
  return jsonb_build_object('status','claimed','claim',booking.claim_id,'load',booking.load_id);
end $$;

create function public.guard_booked_freight_load() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if exists(select 1 from freight_ltl_bookings b where b.tenant_id=old.tenant_id and b.load_id=old.id and b.status in ('booked','booking','review'))
    and (new.status='cancelled' or (old.status='planned' and new.status='planned')) then
    raise exception 'Resolve or cancel the scheduled pickup with the carrier before editing this load';
  end if;
  return new;
end $$;
create trigger guard_booked_freight_load before update on public.freight_loads
  for each row execute function public.guard_booked_freight_load();

create function public.reconcile_freight_pickup(p_load uuid,p_action text,p_confirmation text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('shipping');
begin
  if public.get_user_role() is distinct from 'admin' then raise exception 'Administrator required'; end if;
  if nullif(trim(p_confirmation),'') is null or length(p_confirmation)>120 then raise exception 'Enter the carrier confirmation or review reference'; end if;
  perform 1 from freight_loads where tenant_id=tid and id=p_load and status in ('planned','dispatched','delivered') for update;
  if not found then raise exception 'Choose an available freight load'; end if;
  update freight_ltl_bookings set status='review' where tenant_id=tid and load_id=p_load and status='booking'
    and created_at<now()-interval '3 minutes';
  if p_action='confirmed' then
    update freight_ltl_bookings set status='booked',confirmation=trim(p_confirmation),error=null
      where tenant_id=tid and load_id=p_load and status='review';
  elsif p_action='cancelled' then
    update freight_ltl_bookings set status='failed',error='Carrier review or cancellation confirmed: '||trim(p_confirmation)
      where tenant_id=tid and load_id=p_load and status in ('booked','review');
  else
    raise exception 'Choose a freight pickup reconciliation action';
  end if;
  if not found then raise exception 'This pickup cannot be reconciled'; end if;
end $$;

create function public.record_freight_delivery(p_load uuid,p_signed text,p_delivered timestamptz,p_reference text,p_document uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('shipping'); load freight_loads;
begin
  select * into load from freight_loads where id=p_load and tenant_id=tid and status in ('dispatched','delivered') for update;
  if not found then raise exception 'Dispatch this load before recording its delivery'; end if;
  if p_delivered is null or p_delivered>now() or p_delivered<load.dispatched_at then
    raise exception 'Delivery time must be between dispatch and now';
  end if;
  if p_document is not null and not exists(select 1 from documents where id=p_document and tenant_id=tid
    and entity_type='freight_load' and entity_id=p_load and file_url like tid::text||'/%') then raise exception 'Attach a document for this load'; end if;
  insert into freight_proof_of_delivery(load_id,tenant_id,signed_by,delivered_at,carrier_reference,document_id,recorded_by)
    values(p_load,tid,trim(p_signed),p_delivered,trim(p_reference),p_document,auth.uid())
    on conflict(load_id) do update set signed_by=excluded.signed_by,delivered_at=excluded.delivered_at,carrier_reference=excluded.carrier_reference,
      document_id=coalesce(excluded.document_id,freight_proof_of_delivery.document_id),recorded_by=excluded.recorded_by
    where freight_proof_of_delivery.tenant_id=tid;
  if load.status='dispatched' then perform public.update_freight_load(p_load,'deliver'); end if;
  update freight_loads set delivered_at=p_delivered where tenant_id=tid and id=p_load;
end $$;

revoke all on function public.freight_load_signature(uuid,uuid),public.claim_freight_pickup(uuid,uuid,uuid),
  public.guard_booked_freight_load(),public.reconcile_freight_pickup(uuid,text,text),public.record_freight_delivery(uuid,text,timestamptz,text,uuid)
  from public,anon,authenticated;
grant execute on function public.freight_load_signature(uuid,uuid),public.claim_freight_pickup(uuid,uuid,uuid) to service_role;
grant execute on function public.reconcile_freight_pickup(uuid,text,text),public.record_freight_delivery(uuid,text,timestamptz,text,uuid) to authenticated;
commit;
