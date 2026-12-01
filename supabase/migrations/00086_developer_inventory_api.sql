begin;

create table public.developer_credentials (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  label text not null,
  digest text not null unique check (digest ~ '^[a-f0-9]{64}$'),
  scopes text[] not null,
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  primary key (tenant_id,id)
);
alter table public.developer_credentials enable row level security;
revoke all on public.developer_credentials from public,anon,authenticated;
grant select (tenant_id,id,label,scopes,created_at,expires_at,revoked_at) on public.developer_credentials to authenticated;

create function invexiqs_internal.require_developer_admin() returns uuid
language plpgsql set search_path=public,pg_temp as $$
declare tid uuid:=public.require_warehouse_manager();
begin
  if public.is_demo_visitor() or public.get_user_role() is distinct from 'admin'::user_role
    or not public.warehouse_upgrade_enabled('developer_api')
    or exists(select 1 from tenants t where t.id=tid and t.settings->'is_demo'='true'::jsonb) then
    raise exception 'Developer credentials are unavailable' using errcode='42501';
  end if;
  return tid;
end $$;
create policy developer_credential_listing on public.developer_credentials for select to authenticated
  using (tenant_id=public.get_tenant_id() and public.get_user_role()='admin'
    and not public.is_demo_visitor() and public.warehouse_upgrade_enabled('developer_api'));

create function public.issue_developer_credential(p_digest text,p_label text,p_scopes text[],p_rotate uuid default null)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_developer_admin(); key_id uuid;
begin
  if p_digest is null or p_digest !~ '^[a-f0-9]{64}$' or p_label is null or length(trim(p_label)) not between 1 and 80
    or coalesce(cardinality(p_scopes),0) not between 1 and 3 or array_position(p_scopes,null) is not null
    or not p_scopes<@array['inventory:read','inventory:receive','events:read'] then
    raise exception 'Choose a label and at least one valid scope';
  end if;
  if p_rotate is not null then
    update developer_credentials set revoked_at=now() where tenant_id=tid and id=p_rotate and revoked_at is null;
    if not found then raise exception 'Active credential not found' using errcode='P0002'; end if;
  end if;
  insert into developer_credentials(tenant_id,label,digest,scopes,actor_id,expires_at)
  values(tid,trim(p_label),p_digest,array(select distinct unnest(p_scopes) order by 1),auth.uid(),now()+interval '90 days')
  returning id into key_id;
  return key_id;
end $$;

create function public.revoke_developer_credential(p_id uuid) returns boolean
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=invexiqs_internal.require_developer_admin();
begin
  update developer_credentials set revoked_at=coalesce(revoked_at,now()) where tenant_id=tid and id=p_id;
  return found;
end $$;

create function invexiqs_internal.active_developer_credential(p_digest text) returns developer_credentials
language sql stable set search_path=public,pg_temp as $$
  select k.* from developer_credentials k
  join users u on u.id=k.actor_id and u.tenant_id=k.tenant_id and u.is_active and u.role='admin'
    and u.access_level is distinct from 'scanner_only'
  join tenants t on t.id=k.tenant_id and t.settings->'is_demo' is distinct from 'true'::jsonb
  join tenant_billing b on b.tenant_id=k.tenant_id and (b.status='active' or (b.status='trialing' and b.trial_ends_at>now()))
  join warehouse_upgrade_flags f on f.tenant_id=k.tenant_id and f.feature='developer_api'
  where k.digest=p_digest and k.revoked_at is null and k.expires_at>now()
    and not exists (select 1 from demo_workspaces d where d.tenant_id=k.tenant_id)
$$;

create function public.developer_credential_access(p_digest text)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object('id',k.id,'scopes',k.scopes)
  from invexiqs_internal.active_developer_credential(p_digest) k where k.id is not null
$$;

create function invexiqs_internal.require_developer_scope(p_digest text,p_scope text) returns developer_credentials
language plpgsql stable set search_path=public,pg_temp as $$
declare key developer_credentials:=invexiqs_internal.active_developer_credential(p_digest);
begin
  if key.id is null then raise exception 'Credential invalid' using errcode='28000'; end if;
  if not (p_scope=any(key.scopes)) then raise exception 'Credential lacks scope' using errcode='42501'; end if;
  return key;
end $$;

create table public.warehouse_inventory_events (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  id uuid not null,
  occurred_at timestamptz not null,
  kind text not null,
  actor_id uuid,
  credential_id uuid,
  product_id uuid not null,
  sku text not null,
  stock_unit text not null,
  lot_id uuid,
  reference text,
  correlation_id text,
  origin text not null,
  delta integer not null,
  primary key(tenant_id,id)
);
create index inventory_event_pages on public.warehouse_inventory_events(tenant_id,occurred_at desc,id desc);
alter table public.warehouse_inventory_events enable row level security;
revoke all on public.warehouse_inventory_events from public,anon,authenticated;
grant select on public.warehouse_inventory_events to authenticated;
create policy warehouse_event_review on public.warehouse_inventory_events for select to authenticated
  using (tenant_id=public.get_tenant_id() and public.get_user_role() in ('admin','manager'));

create function invexiqs_internal.record_warehouse_event() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare api_id uuid:=nullif(current_setting('invexiqs.developer_credential',true),'')::uuid;
begin
  insert into warehouse_inventory_events(tenant_id,id,occurred_at,kind,actor_id,credential_id,product_id,sku,stock_unit,lot_id,
    reference,correlation_id,origin,delta)
  select new.tenant_id,new.id,coalesce(new.created_at,now()),new.movement_type::text,new.user_id,api_id,p.id,p.sku,p.unit_of_measure,
    new.lot_id,new.reference_number,coalesce(nullif(current_setting('invexiqs.developer_request',true),''),new.reference_number),
    case when api_id is not null then 'developer_api' else 'warehouse' end,new.quantity
  from products p where p.id=new.product_id and p.tenant_id=new.tenant_id;
  return new;
end $$;
create trigger committed_stock_event after insert on public.stock_movements for each row
execute function invexiqs_internal.record_warehouse_event();

create function public.developer_list_inventory(p_digest text,p_after uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare key developer_credentials:=invexiqs_internal.require_developer_scope(p_digest,'inventory:read');
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'Choose a page size from 1 to 100'; end if;
  return coalesce((select jsonb_agg(to_jsonb(page) order by page.id) from (
    select p.id,p.sku,p.name,p.unit_of_measure as stock_unit,b.on_hand as usable_stock,b.reserved_other as reserved_stock,
      greatest(b.on_hand-b.reserved_other,0) as available_stock,
      coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'unit',u.uom_name,'factor',u.conversion_factor,
        'equivalent_quantity',floor(greatest(b.on_hand-b.reserved_other,0)/u.conversion_factor)) order by u.uom_name,u.id)
        from product_uom_conversions u where u.tenant_id=key.tenant_id and u.product_id=p.id and u.is_sellable
          and u.conversion_factor>0 and u.conversion_factor<100000000),'[]'::jsonb) packages
    from products p
    cross join lateral public.product_shipping_balance(key.tenant_id,p.id,null) b
    where p.tenant_id=key.tenant_id and not p.is_archived and (p_after is null or p.id>p_after)
    order by p.id limit p_limit+1
  ) page),'[]'::jsonb);
end $$;

create function public.developer_list_events(p_digest text,p_before uuid,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare key developer_credentials:=invexiqs_internal.require_developer_scope(p_digest,'events:read');
  cutoff timestamptz;
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'Choose a page size from 1 to 100'; end if;
  if p_before is not null then
    select occurred_at into cutoff from warehouse_inventory_events where tenant_id=key.tenant_id and id=p_before;
    if not found then raise exception 'Invalid event cursor'; end if;
  end if;
  return coalesce((select jsonb_agg(to_jsonb(page) order by page.occurred_at desc,page.id desc) from (
    select id,occurred_at,kind,origin,sku,stock_unit,delta,lot_id,reference,correlation_id
    from warehouse_inventory_events where tenant_id=key.tenant_id
      and (p_before is null or (occurred_at,id)<(cutoff,p_before))
    order by occurred_at desc,id desc limit p_limit+1
  ) page),'[]'::jsonb);
end $$;

create table public.developer_inventory_requests (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  request_id uuid not null,
  inputs jsonb not null,
  result jsonb not null,
  primary key(tenant_id,request_id)
);
alter table public.developer_inventory_requests enable row level security;
revoke all on public.developer_inventory_requests from public,anon,authenticated;

create function public.developer_post_receipt(p_digest text,p_request uuid,p_receipt jsonb,p_bin uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare key developer_credentials:=invexiqs_internal.require_developer_scope(p_digest,'inventory:receive');
  previous developer_inventory_requests; posted jsonb;
  inputs jsonb:=jsonb_build_object('receipt',p_receipt,'bin',p_bin);
  previous_subject text:=current_setting('request.jwt.claim.sub',true);
begin
  if p_request is null or jsonb_typeof(p_receipt) is distinct from 'object' then raise exception 'Receipt required'; end if;
  perform 1 from developer_credentials where tenant_id=key.tenant_id and id=key.id and revoked_at is null for share;
  if not found then raise exception 'Credential invalid' using errcode='28000'; end if;
  perform pg_advisory_xact_lock(hashtext(key.tenant_id::text||p_request::text));
  select * into previous from developer_inventory_requests where tenant_id=key.tenant_id and request_id=p_request;
  if found then
    if previous.inputs<>inputs then raise exception 'Idempotency key already used with another receipt' using errcode='23505'; end if;
    return previous.result;
  end if;
  if exists(select 1 from inventory_operations where tenant_id=key.tenant_id and request_id=p_request) then
    raise exception 'Idempotency key already used' using errcode='23505';
  end if;
  perform set_config('request.jwt.claim.sub',key.actor_id::text,true);
  perform set_config('invexiqs.developer_request',p_request::text,true);
  perform set_config('invexiqs.developer_credential',key.id::text,true);
  if jsonb_typeof(p_receipt->'package')='object' then
    posted:=public.receive_pack_units(p_request,p_receipt-'package',p_bin,(p_receipt->'package'->>'id')::uuid,
      (p_receipt->'package'->>'factor')::numeric);
  elsif p_bin is not null then posted:=public.receive_inventory_to_bin(p_request,p_receipt,p_bin);
  else posted:=public.receive_inventory(p_request,p_receipt);
  end if;
  perform set_config('request.jwt.claim.sub',coalesce(previous_subject,''),true);
  perform set_config('invexiqs.developer_request','',true);
  perform set_config('invexiqs.developer_credential','',true);
  insert into developer_inventory_requests(tenant_id,request_id,inputs,result) values(key.tenant_id,p_request,inputs,posted);
  return posted;
end $$;

revoke all on function public.issue_developer_credential(text,text,text[],uuid),public.revoke_developer_credential(uuid) from public,anon;
grant execute on function public.issue_developer_credential(text,text,text[],uuid),public.revoke_developer_credential(uuid) to authenticated;
revoke all on function public.developer_credential_access(text),public.developer_list_inventory(text,uuid,integer),
  public.developer_list_events(text,uuid,integer),public.developer_post_receipt(text,uuid,jsonb,uuid)
  from public,anon,authenticated;
grant execute on function public.developer_credential_access(text),public.developer_list_inventory(text,uuid,integer),
  public.developer_list_events(text,uuid,integer),public.developer_post_receipt(text,uuid,jsonb,uuid) to service_role;

commit;
