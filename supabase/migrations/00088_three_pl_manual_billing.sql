begin;

create function public.three_pl_billing_enabled() returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
  select public.warehouse_upgrade_enabled('three_pl') and public.get_user_role()='admin'
    and public.tenant_has_access() and not public.is_demo_visitor()
    and not exists(select 1 from tenants t where t.id=public.get_tenant_id() and t.settings->'is_demo'='true'::jsonb)
$$;
revoke all on function public.three_pl_billing_enabled() from public,anon;
grant execute on function public.three_pl_billing_enabled() to authenticated;

create function invexiqs_internal.require_three_pl_admin() returns uuid
language plpgsql set search_path=public,pg_temp as $$
begin
  if public.three_pl_billing_enabled() is not true then raise exception '3PL pilot billing is disabled for this account' using errcode='42501'; end if;
  return public.get_tenant_id();
end $$;

create table public.logistics_clients (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  code text not null,
  name text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  currency_scale integer not null check (currency_scale between 0 and 4),
  primary key (tenant_id,id),
  unique (tenant_id,code)
);

create table public.logistics_rates (
  tenant_id uuid not null,
  id uuid not null default gen_random_uuid(),
  client_id uuid not null,
  service text not null,
  unit text not null,
  effective_on date not null,
  unit_rate numeric(12,4) not null,
  minimum_charge numeric(12,4) not null,
  created_by uuid not null,
  primary key (tenant_id,id),
  foreign key (tenant_id,client_id) references public.logistics_clients(tenant_id,id) on delete cascade,
  unique (tenant_id,client_id,service,unit,effective_on)
);

create table public.logistics_services (
  tenant_id uuid not null,
  id uuid not null,
  client_id uuid not null,
  service text not null,
  unit text not null,
  service_date date not null,
  quantity numeric(12,4) not null check (quantity<>0),
  reference text not null,
  evidence text not null,
  created_by uuid not null,
  reversed_service uuid,
  approval_status text not null default 'pending' check (approval_status in ('pending','approved','cancelled')),
  rate_snapshot jsonb,
  charge numeric(20,4),
  reviewed_by uuid,
  reviewed_at timestamptz,
  primary key (tenant_id,id),
  foreign key (tenant_id,client_id) references public.logistics_clients(tenant_id,id) on delete cascade,
  unique (tenant_id,client_id,reference),
  unique (tenant_id,reversed_service)
);
create index logistics_services_by_client on public.logistics_services(tenant_id,client_id,service_date,id);

create table public.logistics_statements (
  tenant_id uuid not null,
  id uuid not null,
  client_id uuid not null,
  starts_on date not null,
  ends_on date not null,
  currency text not null,
  total numeric(20,4) not null,
  status text not null default 'draft' check (status in ('draft','final')),
  created_by uuid not null,
  finalized_by uuid,
  finalized_at timestamptz,
  primary key (tenant_id,id),
  foreign key (tenant_id,client_id) references public.logistics_clients(tenant_id,id) on delete cascade
);
create table public.logistics_statement_lines (
  tenant_id uuid not null,
  statement_id uuid not null,
  service_id uuid not null,
  service_snapshot jsonb not null,
  amount numeric(20,4) not null,
  primary key (tenant_id,service_id),
  foreign key (tenant_id,statement_id) references public.logistics_statements(tenant_id,id) on delete cascade
);
create index logistics_statement_rows on public.logistics_statement_lines(tenant_id,statement_id);

do $$
declare relation text;
begin
  foreach relation in array array['logistics_clients','logistics_rates','logistics_services','logistics_statements','logistics_statement_lines'] loop
    execute format('alter table public.%I enable row level security',relation);
    execute format('revoke all on public.%I from public,anon,authenticated',relation);
    execute format('grant select on public.%I to authenticated',relation);
    execute format('create policy pilot_billing_review on public.%I for select to authenticated using
      (tenant_id=public.get_tenant_id() and public.three_pl_billing_enabled())',relation);
  end loop;
end $$;

create function invexiqs_internal.lock_logistics_client(p_tenant uuid,p_client uuid) returns logistics_clients
language plpgsql set search_path=public,pg_temp as $$
declare client logistics_clients;
begin
  select * into client from logistics_clients where tenant_id=p_tenant and id=p_client for update;
  if not found then raise exception 'Billing client not found' using errcode='P0002'; end if;
  return client;
end $$;

create function public.register_logistics_client(p_code text,p_name text,p_currency text,p_scale integer)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_three_pl_admin(); client_id uuid;
begin
  if coalesce(p_code,'') !~ '^[A-Z0-9][A-Z0-9-]{0,29}$' or coalesce(length(trim(p_name)),0) not between 1 and 150
    or coalesce(p_currency,'') !~ '^[A-Z]{3}$' or coalesce(p_scale,-1) not between 0 and 4 then
    raise exception 'Enter a client code, name and currency settings';
  end if;
  insert into logistics_clients(tenant_id,code,name,currency,currency_scale) values(tid,p_code,trim(p_name),p_currency,p_scale)
    returning id into client_id;
  return client_id;
end $$;

create function invexiqs_internal.valid_logistics_units(p_service text,p_unit text) returns boolean
language sql immutable set search_path=public,pg_temp as $$
  select coalesce(p_service in ('receiving','picking','packing','storage','labeling','rework','other')
    and p_unit in ('each','order','pallet','pallet_day','bin_day','minute'),false)
$$;

create function invexiqs_internal.logistics_calendar_day(p_tenant uuid) returns date
language sql stable set search_path=public,pg_temp as $$
  select (now() at time zone coalesce((select z.name from tenants t join pg_timezone_names z
    on z.name=t.settings->>'timezone' where t.id=p_tenant),'UTC'))::date
$$;

create function public.add_logistics_rate(p_client uuid,p_service text,p_unit text,p_effective date,p_rate numeric,p_minimum numeric)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_three_pl_admin(); rate_id uuid;
begin
  perform invexiqs_internal.lock_logistics_client(tid,p_client);
  if not invexiqs_internal.valid_logistics_units(p_service,p_unit) or p_effective is null
    or p_rate is null or p_rate<0 or p_rate>=100000000 or p_rate<>round(p_rate,4)
    or p_minimum is null or p_minimum<0 or p_minimum>=100000000 or p_minimum<>round(p_minimum,4) then
    raise exception 'Enter a valid service, effective date, rate and minimum';
  end if;
  insert into logistics_rates(tenant_id,client_id,service,unit,effective_on,unit_rate,minimum_charge,created_by)
    values(tid,p_client,p_service,p_unit,p_effective,p_rate,p_minimum,auth.uid()) returning id into rate_id;
  return rate_id;
end $$;

create function public.record_logistics_service(
  p_id uuid,p_client uuid,p_service text,p_unit text,p_date date,p_quantity numeric,p_reference text,p_evidence text
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_three_pl_admin(); existing logistics_services;
begin
  perform invexiqs_internal.lock_logistics_client(tid,p_client);
  if p_id is null or not invexiqs_internal.valid_logistics_units(p_service,p_unit)
    or p_date is null or p_date>invexiqs_internal.logistics_calendar_day(tid) or p_quantity is null
    or p_quantity<=0 or p_quantity>=100000000 or p_quantity<>round(p_quantity,4)
    or coalesce(length(trim(p_reference)),0) not between 1 and 100 or coalesce(length(trim(p_evidence)),0) not between 1 and 1000 then
    raise exception 'Enter completed work, an exact quantity, a reference and evidence';
  end if;
  select * into existing from logistics_services where tenant_id=tid and id=p_id;
  if found then
    if row(existing.client_id,existing.service,existing.unit,existing.service_date,existing.quantity,existing.reference,existing.evidence)
      is distinct from row(p_client,p_service,p_unit,p_date,p_quantity,trim(p_reference),trim(p_evidence)) then
      raise exception 'This service identifier is already in use';
    end if;
    return p_id;
  end if;
  insert into logistics_services(tenant_id,id,client_id,service,unit,service_date,quantity,reference,evidence,created_by)
    values(tid,p_id,p_client,p_service,p_unit,p_date,p_quantity,trim(p_reference),trim(p_evidence),auth.uid());
  return p_id;
end $$;

create function public.review_logistics_service(p_id uuid,p_action text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_three_pl_admin(); event logistics_services; client logistics_clients;
  rate logistics_rates;
begin
  select * into event from logistics_services where tenant_id=tid and id=p_id;
  if not found then raise exception 'Service record not found' using errcode='P0002'; end if;
  client:=invexiqs_internal.lock_logistics_client(tid,event.client_id);
  select * into strict event from logistics_services where tenant_id=tid and id=p_id for update;
  if p_action='approve' and event.approval_status='pending' then
    select * into rate from logistics_rates where tenant_id=tid and client_id=event.client_id
      and service=event.service and unit=event.unit and effective_on<=event.service_date order by effective_on desc limit 1;
    if not found then raise exception 'Add the applicable rate before approving this service'; end if;
    update logistics_services set approval_status='approved',reviewed_by=auth.uid(),reviewed_at=now(),
      charge=round(greatest(event.quantity*rate.unit_rate,rate.minimum_charge),client.currency_scale),
      rate_snapshot=jsonb_build_object('id',rate.id,'effective_on',rate.effective_on,'unit_rate',rate.unit_rate,
        'minimum',rate.minimum_charge,'currency',client.currency,'scale',client.currency_scale)
    where tenant_id=tid and id=p_id returning * into event;
  elsif p_action='cancel' and event.approval_status in ('pending','approved') and event.reversed_service is null
    and not exists(select 1 from logistics_statement_lines where tenant_id=tid and service_id=p_id) then
    update logistics_services set approval_status='cancelled',reviewed_by=auth.uid(),reviewed_at=now()
    where tenant_id=tid and id=p_id returning * into event;
  elsif not (p_action='approve' and event.approval_status='approved' or p_action='cancel' and event.approval_status='cancelled') then
    raise exception 'This service cannot be changed';
  end if;
  return jsonb_build_object('status',event.approval_status,'amount',event.charge);
end $$;

create function public.reverse_logistics_service(p_id uuid,p_original uuid,p_date date,p_reason text) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_three_pl_admin(); event logistics_services; existing logistics_services;
begin
  if p_id is null or p_date is null or p_date>invexiqs_internal.logistics_calendar_day(tid)
    or coalesce(length(trim(p_reason)),0) not between 1 and 1000 then
    raise exception 'Choose an adjustment date and explain the correction';
  end if;
  select e.* into event from logistics_services e join logistics_statement_lines l on l.tenant_id=e.tenant_id and l.service_id=e.id
    join logistics_statements s on s.tenant_id=l.tenant_id and s.id=l.statement_id and s.status='final'
    where e.tenant_id=tid and e.id=p_original and e.reversed_service is null;
  if not found then raise exception 'Choose a finalized original service'; end if;
  perform invexiqs_internal.lock_logistics_client(tid,event.client_id);
  select * into existing from logistics_services where tenant_id=tid and reversed_service=p_original;
  if found then
    if existing.id=p_id and existing.service_date=p_date and existing.evidence=trim(p_reason) then return p_id; end if;
    raise exception 'This service already has a reversal';
  end if;
  insert into logistics_services(tenant_id,id,client_id,service,unit,service_date,quantity,reference,evidence,created_by,
    reversed_service,approval_status,rate_snapshot,charge,reviewed_by,reviewed_at)
    values(tid,p_id,event.client_id,event.service,event.unit,p_date,-event.quantity,'REV-'||p_original::text,trim(p_reason),auth.uid(),
      p_original,'approved',event.rate_snapshot,-event.charge,auth.uid(),now());
  return p_id;
end $$;

create function public.prepare_logistics_statement(p_id uuid,p_client uuid,p_start date,p_end date,p_draft boolean)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_three_pl_admin(); client logistics_clients;
  existing logistics_statements; charges jsonb; amount numeric; item jsonb;
begin
  client:=invexiqs_internal.lock_logistics_client(tid,p_client);
  if p_start is null or p_end is null or p_end<p_start or p_end>invexiqs_internal.logistics_calendar_day(tid) or p_end-p_start>365
    or p_draft is null or (p_draft and p_id is null) then raise exception 'Choose an inclusive billing period up to 366 days'; end if;
  if p_draft then
    select * into existing from logistics_statements where tenant_id=tid and id=p_id;
    if found then
      if row(existing.client_id,existing.starts_on,existing.ends_on) is distinct from row(p_client,p_start,p_end) then
        raise exception 'This statement identifier is already in use';
      end if;
      select coalesce(jsonb_agg(service_snapshot order by service_snapshot->>'date',service_id),'[]') into charges
      from logistics_statement_lines where tenant_id=tid and statement_id=p_id;
      return jsonb_build_object('id',p_id,'status',existing.status,'total',existing.total,'currency',existing.currency,'lines',charges);
    end if;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('service_id',e.id,'reference',e.reference,'service',e.service,
    'unit',e.unit,'quantity',e.quantity,'date',e.service_date,'amount',e.charge,'rate',e.rate_snapshot,'reverses',e.reversed_service)
    order by e.service_date,e.id),'[]'),coalesce(sum(e.charge),0) into charges,amount
  from (select * from logistics_services s where s.tenant_id=tid and s.client_id=p_client
    and s.approval_status='approved' and s.service_date between p_start and p_end
    and not exists(select 1 from logistics_statement_lines l where l.tenant_id=tid and l.service_id=s.id)
    order by s.service_date,s.id limit 501) e;
  if jsonb_array_length(charges)>500 then raise exception 'Choose a shorter billing period'; end if;
  if p_draft then
    if jsonb_array_length(charges)=0 then raise exception 'No approved unbilled services in this period'; end if;
    insert into logistics_statements(tenant_id,id,client_id,starts_on,ends_on,currency,total,created_by)
      values(tid,p_id,p_client,p_start,p_end,client.currency,amount,auth.uid());
    for item in select value from jsonb_array_elements(charges) loop
      insert into logistics_statement_lines(tenant_id,statement_id,service_id,service_snapshot,amount)
        values(tid,p_id,(item->>'service_id')::uuid,item,(item->>'amount')::numeric);
    end loop;
  end if;
  return jsonb_build_object('id',p_id,'status',case when p_draft then 'draft' else 'preview' end,
    'total',amount,'currency',client.currency,'lines',charges);
end $$;

create function public.finalize_logistics_statement(p_id uuid) returns boolean
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_three_pl_admin();
begin
  update logistics_statements set status='final',finalized_by=coalesce(finalized_by,auth.uid()),finalized_at=coalesce(finalized_at,now())
    where tenant_id=tid and id=p_id;
  return found;
end $$;

revoke all on function public.register_logistics_client(text,text,text,integer),public.add_logistics_rate(uuid,text,text,date,numeric,numeric),
  public.record_logistics_service(uuid,uuid,text,text,date,numeric,text,text),public.review_logistics_service(uuid,text),
  public.reverse_logistics_service(uuid,uuid,date,text),public.prepare_logistics_statement(uuid,uuid,date,date,boolean),
  public.finalize_logistics_statement(uuid) from public,anon;
grant execute on function public.register_logistics_client(text,text,text,integer),public.add_logistics_rate(uuid,text,text,date,numeric,numeric),
  public.record_logistics_service(uuid,uuid,text,text,date,numeric,text,text),public.review_logistics_service(uuid,text),
  public.reverse_logistics_service(uuid,uuid,date,text),public.prepare_logistics_statement(uuid,uuid,date,date,boolean),
  public.finalize_logistics_statement(uuid) to authenticated;

commit;
