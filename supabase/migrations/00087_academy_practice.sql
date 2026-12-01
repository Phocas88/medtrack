begin;

create table public.academy_attempts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null,
  sandbox_user_id uuid not null unique,
  sandbox_tenant_id uuid not null unique,
  curriculum text not null default 'associate-1' check (curriculum='associate-1'),
  started_at timestamptz not null default now(),
  query_at timestamptz,
  attempts integer not null default 0,
  last_score integer,
  completed_at timestamptz
);
alter table public.academy_attempts enable row level security;
revoke all on public.academy_attempts from public,anon,authenticated;
create index academy_member_history on public.academy_attempts(tenant_id,member_id,started_at desc);

create function invexiqs_internal.academy_member_eligible(p_member uuid)
returns boolean language sql stable set search_path=public,pg_temp as $$
  select exists(select 1 from users u join warehouse_upgrade_flags f on f.tenant_id=u.tenant_id and f.feature='academy_training'
    join tenants t on t.id=u.tenant_id and t.settings->'is_demo' is distinct from 'true'::jsonb
    join tenant_billing b on b.tenant_id=u.tenant_id and (b.status='active' or b.status='trialing' and b.trial_ends_at>now())
    where u.id=p_member and u.is_active and u.role in ('admin','manager') and u.access_level is distinct from 'scanner_only')
$$;

create function public.academy_can_start()
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select invexiqs_internal.academy_member_eligible(auth.uid())
$$;

create function public.begin_academy_attempt(p_member uuid,p_sandbox_user uuid) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare started uuid;
begin
  if not invexiqs_internal.academy_member_eligible(p_member) then raise exception 'Training is disabled' using errcode='42501'; end if;
  insert into academy_attempts(tenant_id,member_id,sandbox_user_id,sandbox_tenant_id)
  select u.tenant_id,u.id,d.user_id,d.tenant_id from users u cross join demo_workspaces d
  join auth.users a on a.id=d.user_id and a.raw_app_meta_data->'invexiqs_academy'='true'::jsonb
  join tenants t on t.id=d.tenant_id and t.slug='public-demo-'||d.user_id::text and t.settings->'is_demo'='true'::jsonb
  where u.id=p_member and d.user_id=p_sandbox_user and d.expires_at>now()
  returning id into started;
  if started is null then raise exception 'A valid training sandbox is required'; end if;
  return started;
end $$;

create function invexiqs_internal.current_academy_attempt() returns academy_attempts
language sql stable set search_path=public,pg_temp as $$
  select a.* from academy_attempts a
  where a.sandbox_user_id=auth.uid() and a.sandbox_tenant_id=public.get_tenant_id()
    and invexiqs_internal.academy_member_eligible(a.member_id)
    and exists(select 1 from demo_workspaces d where d.tenant_id=a.sandbox_tenant_id and d.user_id=auth.uid() and d.expires_at>now())
$$;

create function invexiqs_internal.academy_evidence(a academy_attempts) returns jsonb
language sql stable set search_path=public,pg_temp as $$
  select jsonb_build_object(
    'received', exists(select 1 from stock_movements m join products p on p.id=m.product_id and p.tenant_id=m.tenant_id
      where m.tenant_id=a.sandbox_tenant_id and m.user_id=a.sandbox_user_id and m.movement_type='receive'
        and m.quantity=4 and p.sku='HBR-DEMO-KRAFT' and m.reference_number='ACADEMY-RECEIPT-1' and m.created_at>=a.started_at),
    'counted', exists(select 1 from cycle_counts c where c.tenant_id=a.sandbox_tenant_id and c.count_number='HBR-DEMO-CC-REVIEW'
      and c.status='approved' and c.approved_by=a.sandbox_user_id and c.approved_at>=a.started_at),
    'shipped', exists(select 1 from shipments s join sales_orders o on o.id=s.order_id and o.tenant_id=s.tenant_id
      where s.tenant_id=a.sandbox_tenant_id and s.shipped_by=a.sandbox_user_id and o.order_number='HBR-DEMO-SO-AGING'
        and o.status='shipped' and s.created_at>=a.started_at),
    'queried', a.query_at is not null
  )
$$;

create function public.academy_workspace() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare a academy_attempts:=invexiqs_internal.current_academy_attempt();
begin
  if a.id is not null then
    return jsonb_build_object('mode','practice','curriculum',a.curriculum,'score',a.last_score,'attempts',a.attempts,
      'completed_at',a.completed_at,'certificate_id',case when a.completed_at is not null then a.id end,
      'evidence',invexiqs_internal.academy_evidence(a),
      'count_id',(select c.id from cycle_counts c where c.tenant_id=a.sandbox_tenant_id and c.count_number='HBR-DEMO-CC-REVIEW'),
      'order_id',(select o.id from sales_orders o where o.tenant_id=a.sandbox_tenant_id and o.order_number='HBR-DEMO-SO-AGING'));
  end if;
  if invexiqs_internal.academy_member_eligible(auth.uid()) then
    return jsonb_build_object('mode','launch','history',coalesce((select jsonb_agg(to_jsonb(h) order by h.started_at desc) from (
      select id,curriculum,started_at,completed_at,last_score from academy_attempts where tenant_id=public.get_tenant_id()
        and member_id=auth.uid() order by started_at desc limit 20
    ) h),'[]'::jsonb));
  end if;
  return null;
end $$;

create function public.academy_sample_query() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare a academy_attempts:=invexiqs_internal.current_academy_attempt();
begin
  if a.id is null then raise exception 'A training sandbox is required' using errcode='42501'; end if;
  update academy_attempts set query_at=coalesce(query_at,now()) where id=a.id;
  return (select jsonb_agg(to_jsonb(output) order by output.sku) from (
    with sample_stock(sku,bin,quantity) as (
      values ('CARTON','P-01',24),('CARTON','B-01',48),('TAPE','P-01',8)
    )
    select sku,sum(quantity) stock_units from sample_stock group by sku
  ) output);
end $$;

create function public.score_academy_assessment(p_version text,p_answers jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare a academy_attempts:=invexiqs_internal.current_academy_attempt();
  points integer:=0; steps jsonb;
begin
  if a.id is null then raise exception 'A training sandbox is required' using errcode='42501'; end if;
  if p_version is distinct from a.curriculum or jsonb_typeof(p_answers) is distinct from 'object'
    or octet_length(p_answers::text)>1000 then raise exception 'Review the current assessment'; end if;
  steps:=invexiqs_internal.academy_evidence(a);
  if not (steps @> '{"received":true,"counted":true,"shipped":true,"queried":true}') then
    raise exception 'Complete all practice exercises before submitting the assessment';
  end if;
  if p_answers->>'receiving'='lot' then points:=points+1; end if;
  if p_answers->>'counts'='review' then points:=points+1; end if;
  if p_answers->>'reservation'='available' then points:=points+1; end if;
  if p_answers->>'query'='72' then points:=points+1; end if;
  update academy_attempts set attempts=attempts+1,last_score=points,
    completed_at=case when points=4 then coalesce(completed_at,now()) else completed_at end
  where id=a.id returning * into a;
  return jsonb_build_object('score',points,'total',4,'attempts',a.attempts,'completed_at',a.completed_at,
    'certificate_id',case when a.completed_at is not null then a.id end);
end $$;

revoke all on function public.begin_academy_attempt(uuid,uuid) from public,anon,authenticated;
grant execute on function public.begin_academy_attempt(uuid,uuid) to service_role;
revoke all on function public.academy_can_start(),public.academy_workspace(),public.academy_sample_query(),
  public.score_academy_assessment(text,jsonb) from public,anon;
grant execute on function public.academy_can_start(),public.academy_workspace(),public.academy_sample_query(),
  public.score_academy_assessment(text,jsonb) to authenticated;

commit;
