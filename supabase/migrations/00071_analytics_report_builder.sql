begin;

alter table public.stock_movements add column report_location_id uuid;

create function public.capture_stock_movement_location() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
  if new.report_location_id is not null then
    if not exists(select 1 from locations where tenant_id=new.tenant_id and id=new.report_location_id) then
      raise exception 'Stock movement warehouse unavailable';
    end if;
    return new;
  end if;
  if new.lot_id is not null then
    select l.location_id into new.report_location_id from lots l where l.tenant_id=new.tenant_id and l.id=new.lot_id;
  end if;
  return new;
end $$;
create trigger capture_stock_movement_location before insert on public.stock_movements
  for each row execute function public.capture_stock_movement_location();
create index stock_movements_report_idx on public.stock_movements(tenant_id,created_at,product_id);

create table public.analytics_reports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  name text not null check(length(trim(name)) between 1 and 80),
  metrics text[] not null check(cardinality(metrics) between 1 and 5
    and metrics<@array['received','shipped','returned','net','movements']),
  group_by text not null check(group_by in ('day','week','sku','warehouse')),
  location_id uuid references public.locations(id) on delete set null,
  product_id uuid references public.products(id) on delete set null,
  lookback integer not null check(lookback between 1 and 365),
  cadence text not null check(cadence in ('off','daily','weekly')),
  email boolean not null default false,
  created_at timestamptz not null default now(),
  unique(tenant_id,user_id,name)
);

create table public.analytics_report_runs (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.analytics_reports(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  run_date date not null,
  data jsonb not null,
  unique(report_id,run_date)
);
create index analytics_report_runs_owner_idx on public.analytics_report_runs(tenant_id,user_id,run_date desc);
do $$ declare tbl text; begin
  foreach tbl in array array['analytics_reports','analytics_report_runs'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from public,anon,authenticated',tbl);
    execute format('grant select on public.%I to authenticated,service_role',tbl);
    execute format('create policy analytics_owner on public.%I for select to authenticated using
      (tenant_id=(select public.get_tenant_id()) and user_id=(select auth.uid()) and (select public.suite_has_access(''analytics'')))',tbl);
    execute format('create trigger enforce_tenant_relations before insert or update on public.%I for each row execute function public.enforce_tenant_relations()',tbl);
  end loop;
end $$;
grant insert,update,delete on public.analytics_reports to authenticated;
create policy analytics_report_write on public.analytics_reports for all to authenticated
  using(tenant_id=(select public.get_tenant_id()) and user_id=(select auth.uid()) and (select public.suite_has_access('analytics')) and auth.uid() is not null)
  with check(tenant_id=(select public.get_tenant_id()) and user_id=(select auth.uid()) and (select public.suite_has_access('analytics')));

create function public.build_analytics_report(p_tenant uuid,p_options jsonb,p_start date,p_end date)
returns jsonb language plpgsql stable set search_path=public,pg_temp as $$
declare grp text:=p_options->>'group_by'; wh uuid:=(p_options->>'location_id')::uuid;
  selected_product uuid:=(p_options->>'product_id')::uuid; metric_keys text[]; report_rows jsonb; row_count bigint; totals jsonb;
begin
  if p_start is null or p_end is null or p_end<p_start or p_end-p_start>=365 then
    raise exception 'Choose a date range of up to 365 days';
  end if;
  if grp is null or grp not in ('day','week','sku','warehouse') then raise exception 'Choose a report grouping'; end if;
  if wh is not null and not exists(select 1 from locations where tenant_id=p_tenant and id=wh) then raise exception 'Warehouse unavailable'; end if;
  if selected_product is not null and not exists(select 1 from products where tenant_id=p_tenant and id=selected_product) then
    raise exception 'Product unavailable';
  end if;
  select array_agg(key order by ord) into metric_keys from jsonb_array_elements_text(p_options->'metrics') with ordinality as m(key,ord);
  if coalesce(cardinality(metric_keys),0) not between 1 and 5 or
    not (metric_keys<@array['received','shipped','returned','net','movements']) then raise exception 'Choose supported report metrics'; end if;
  with buckets as materialized (
    select case grp
        when 'day' then (m.created_at at time zone 'UTC')::date::text
        when 'week' then date_trunc('week',m.created_at at time zone 'UTC')::date::text
        when 'sku' then coalesce(p.sku,'Unassigned SKU')
        else coalesce(l.code||' · '||l.name,'Unassigned warehouse') end bucket,
      coalesce(sum(m.quantity::bigint) filter(where m.movement_type='receive'),0) received,
      -coalesce(sum(m.quantity::bigint) filter(where m.movement_type='ship'),0) shipped,
      coalesce(sum(m.quantity::bigint) filter(where m.movement_type='return' and m.quantity>0),0) returned,
      sum(m.quantity::bigint) net,count(*) movements
    from stock_movements m
    left join products p on p.id=m.product_id and p.tenant_id=m.tenant_id
    left join locations l on l.id=m.report_location_id and l.tenant_id=m.tenant_id
    where m.tenant_id=p_tenant and m.created_at>=(p_start::timestamp at time zone 'UTC')
      and m.created_at<((p_end+1)::timestamp at time zone 'UTC')
      and (wh is null or m.report_location_id=wh) and (selected_product is null or m.product_id=selected_product)
    group by 1
  ), limited as (
    select * from buckets order by bucket limit 2000
  )
  select (select coalesce(jsonb_agg(to_jsonb(r) order by r.bucket),'[]') from limited r),count(*),
    jsonb_build_object('received',coalesce(sum(received),0),'shipped',coalesce(sum(shipped),0),
      'returned',coalesce(sum(returned),0),'net',coalesce(sum(net),0),'movements',coalesce(sum(movements),0))
    into report_rows,row_count,totals from buckets;
  return jsonb_build_object('start',p_start,'end',p_end,'metrics',metric_keys,'groupBy',grp,'rows',report_rows,
    'totalGroups',row_count,'totals',totals);
end $$;

create function public.preview_analytics_report(p_options jsonb,p_start date,p_end date) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  return public.build_analytics_report(public.require_suite_access('analytics'),p_options,p_start,p_end);
end $$;

create function public.schedule_analytics_reports() returns integer
language plpgsql security definer set search_path=public,pg_temp as $$
declare report analytics_reports; report_run uuid; today date:=(now() at time zone 'UTC')::date; completed integer:=0;
begin
  for report in select r.* from analytics_reports r join users u on u.id=r.user_id and u.tenant_id=r.tenant_id
    where u.is_active and u.role in ('admin','manager') and u.access_level is distinct from 'scanner_only'
      and public.suite_workspace_available(r.tenant_id,'analytics')
      and (r.cadence='daily' or (r.cadence='weekly' and extract(isodow from today)=1))
      and not exists(select 1 from analytics_report_runs e where e.report_id=r.id and e.run_date=today)
    order by (select max(e.run_date) from analytics_report_runs e where e.report_id=r.id) nulls first,
      r.created_at,r.id limit 50 for update of r skip locked
  loop
    insert into analytics_report_runs(report_id,tenant_id,user_id,run_date,data)
      values(report.id,report.tenant_id,report.user_id,today,
        public.build_analytics_report(report.tenant_id,to_jsonb(report),today-report.lookback,today-1))
      on conflict(report_id,run_date) do nothing returning id into report_run;
    if report_run is not null then
      insert into notifications(tenant_id,user_id,notification_type,priority,title,message,entity_type,entity_id,is_email_sent)
        values(report.tenant_id,report.user_id,'general','low','Analytics report ready',report.name||' is available in Analytics.',
          'analytics_report',report_run,not report.email);
      completed:=completed+1;
    end if;
  end loop;
  return completed;
end $$;

revoke all on function public.capture_stock_movement_location(),public.build_analytics_report(uuid,jsonb,date,date),
  public.preview_analytics_report(jsonb,date,date),public.schedule_analytics_reports() from public,anon,authenticated;
grant execute on function public.preview_analytics_report(jsonb,date,date) to authenticated;
grant execute on function public.schedule_analytics_reports() to service_role;
commit;
