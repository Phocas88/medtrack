begin;

create table public.site_traffic_owners (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table public.site_traffic_browsers (
  id uuid primary key default gen_random_uuid(),
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

create table public.site_traffic_sessions (
  id uuid primary key default gen_random_uuid(),
  browser_id uuid references public.site_traffic_browsers(id) on delete set null,
  is_returning boolean,
  started_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  entry_path text not null,
  country text,
  region text,
  city text,
  latitude numeric(4,1),
  longitude numeric(4,1),
  origin text not null,
  referrer text,
  campaign text,
  device text not null,
  browser text not null,
  os text not null
);

create table public.site_traffic_events (
  id uuid primary key,
  session_id uuid not null references public.site_traffic_sessions(id) on delete cascade,
  happened_at timestamptz not null default now(),
  kind text not null check (kind in ('page', 'pricing', 'demo', 'signup', 'inquiry')),
  path text not null,
  seconds integer not null default 0 check (seconds between 0 and 1800)
);

create index site_traffic_session_start on public.site_traffic_sessions(started_at desc);
create index site_traffic_session_browser on public.site_traffic_sessions(browser_id) where browser_id is not null;
create index site_traffic_browser_expiry on public.site_traffic_browsers(last_seen);
create index site_traffic_event_session on public.site_traffic_events(session_id, happened_at, id);

do $$
declare t text;
begin
  foreach t in array array['site_traffic_owners','site_traffic_browsers','site_traffic_sessions','site_traffic_events'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update,delete on public.%I to service_role',t);
  end loop;
end $$;

create function public.record_site_traffic(
  p_event uuid, p_kind text, p_path text, p_session uuid, p_browser uuid, p_remember boolean,
  p_context jsonb, p_seconds integer default 0
) returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  checked_at timestamptz := clock_timestamp();
  visit public.site_traffic_sessions;
  identity public.site_traffic_browsers;
  previous_session uuid;
  updated_session uuid;
begin
  if p_kind = 'engagement' then
    update public.site_traffic_events e
      set seconds = greatest(e.seconds,least(1800,greatest(0,p_seconds)))
      where e.id=p_event and e.session_id=p_session and e.kind='page'
        and e.happened_at > checked_at-interval '2 hours'
      returning e.session_id into updated_session;
    if updated_session is not null then
      update public.site_traffic_sessions set last_seen=greatest(last_seen,checked_at) where id=updated_session;
    end if;
    return null;
  end if;

  if p_kind is null or p_kind not in ('page','pricing','demo','signup','inquiry','remember') or p_path is null then
    raise exception 'Invalid traffic event';
  end if;

  -- Lock the visit before a duplicate event or consent change can modify it.
  if p_session is not null then
    select * into visit from public.site_traffic_sessions
      where id=p_session and (browser_id is null or (p_remember and browser_id=p_browser))
        and last_seen > checked_at-interval '30 minutes' for update;
  end if;

  select e.session_id into previous_session from public.site_traffic_events e where e.id=p_event;
  if previous_session is not null then
    if previous_session=visit.id then
      return jsonb_build_object('session',visit.id,'browser',visit.browser_id);
    end if;
    return null;
  end if;

  if visit.id is null and p_kind in ('pricing','remember') then return null; end if;

  if p_remember then
    if p_browser is not null then
      update public.site_traffic_browsers set last_seen=greatest(last_seen,checked_at)
        where id=p_browser returning * into identity;
    end if;
    if identity.id is null then
      insert into public.site_traffic_browsers(first_seen,last_seen)
        values(checked_at,checked_at) returning * into identity;
    end if;
  end if;

  if visit.id is null then
    insert into public.site_traffic_sessions(
      browser_id,is_returning,started_at,last_seen,entry_path,
      country,region,city,latitude,longitude,origin,referrer,campaign,device,browser,os
    ) values(
      identity.id, identity.first_seen < checked_at, checked_at, checked_at, p_path,
      p_context->>'country',p_context->>'region',p_context->>'city',
      (p_context->>'latitude')::numeric,(p_context->>'longitude')::numeric,
      coalesce(p_context->>'origin','Direct'),p_context->>'referrer',p_context->>'campaign',
      coalesce(p_context->>'device','Other'),coalesce(p_context->>'browser','Other'),coalesce(p_context->>'os','Other')
    ) returning * into visit;
  else
    update public.site_traffic_sessions set
      last_seen=greatest(last_seen,checked_at),
      browser_id=coalesce(browser_id,identity.id),
      is_returning=coalesce(is_returning,identity.first_seen < started_at)
    where id=visit.id returning * into visit;
  end if;

  if p_kind <> 'remember' then
    insert into public.site_traffic_events(id,session_id,happened_at,kind,path)
      values(p_event,visit.id,checked_at,p_kind,p_path) on conflict (id) do nothing;
    if not found then
      -- Concurrent retries must not leave an extra visit or browser record behind.
      raise exception 'Duplicate traffic event' using errcode='23505';
    end if;
  end if;
  return jsonb_build_object('session',visit.id,'browser',visit.browser_id);
end $$;

create function public.site_traffic_report(p_days integer, p_zone text)
returns jsonb language plpgsql stable set search_path = public, pg_temp as $$
declare
  finish timestamptz := now();
  first_day date;
  starts timestamptz;
  report jsonb;
begin
  if p_days is null or p_days not in (1,7,30,90) or p_zone is null
    or not exists(select 1 from pg_timezone_names where name=p_zone)
  then raise exception 'Invalid report period'; end if;

  first_day := (finish at time zone p_zone)::date - (p_days-1);
  starts := first_day::timestamp at time zone p_zone;
  with sessions as materialized (
    select s.*, b.first_seen, s.started_at at time zone p_zone as local_start
    from public.site_traffic_sessions s left join public.site_traffic_browsers b on b.id=s.browser_id
    where s.started_at>=starts and s.started_at<finish
  ), events as materialized (
    select e.* from public.site_traffic_events e join sessions s on s.id=e.session_id
    where e.happened_at<finish
  ), per_session as (
    select session_id, count(*) filter(where kind='page') as views, sum(seconds) as engaged_seconds,
      coalesce(bool_or(kind in ('demo','signup','inquiry')),false) as converted,
      (array_agg(path order by happened_at desc,id desc) filter (where kind='page'))[1] as exit_path
    from events group by session_id
  ), visits as materialized (
    select s.*, coalesce(e.views,0) as views, coalesce(e.engaged_seconds,0) as engaged_seconds,
      coalesce(e.converted,false) as converted,
      (coalesce(e.views,0)>=2 or coalesce(e.engaged_seconds,0)>=10 or coalesce(e.converted,false)) as engaged,
      e.exit_path
    from sessions s left join per_session e on e.session_id=s.id
  ), browsers as (
    select browser_id,min(first_seen) first_seen,count(*) visits
    from visits where browser_id is not null group by browser_id
  ), calendar as (
    select (first_day+n)::text as visit_day from generate_series(0,p_days-1) n
  ), daily as (
    select local_start::date::text as visit_day,count(*) sessions,sum(views) pageviews,
      count(*) filter(where is_returning=true) revisits
    from visits group by 1
  ), hours as (
    select extract(isodow from local_start)::int as weekday,extract(hour from local_start)::int as hour,count(*) sessions
    from visits group by 1,2
  ), cities as (
    select city,region,country,round(avg(latitude),1) latitude,round(avg(longitude),1) longitude,
      count(*) sessions,count(distinct browser_id) browsers
    from visits where city is not null and country is not null
    group by city,region,country order by sessions desc,country,region,city limit 50
  ), dimensions as (
    select d.key,d.label,count(*) sessions,sum(views) pageviews,count(*) filter(where converted) conversions
    from visits cross join lateral (values
      ('countries',country),('sources',origin),('referrers',referrer),('campaigns',campaign),
      ('devices',device),('browsers',browser),('systems',os),('entries',entry_path),('exits',exit_path)
    ) d(key,label)
    where d.label is not null group by d.key,d.label
  ), ranked as (
    select *,row_number() over(partition by key order by sessions desc,label) rank from dimensions
  ), top_pages as (
    select path label,count(*) pageviews,count(distinct session_id) sessions
      from events where kind='page' group by path order by pageviews desc,path limit 15
  ), recent as (
    select started_at,last_seen,country,region,city,origin,entry_path,device,views,engaged_seconds,is_returning,
      substring(md5(browser_id::text),1,8) as browser_code
    from visits order by started_at desc,id desc limit 25
  )
  select jsonb_build_object(
    'from',starts,'through',finish,'zone',p_zone,
    'totals',(select jsonb_build_object(
      'sessions',count(*),'pageviews',coalesce(sum(views),0),
      'engaged',count(*) filter(where engaged),
      'converting',count(*) filter(where converted),
      'engagedSeconds',coalesce(sum(engaged_seconds),0),
      'measuredSessions',count(*) filter(where engaged_seconds>0),
      'recognizedSessions',count(*) filter(where browser_id is not null),
      'returningSessions',count(*) filter(where is_returning=true),
      'recentSessions',count(*) filter(where last_seen>=finish-interval '5 minutes'),
      'unmapped',count(*) filter(where city is null or country is null or latitude is null or longitude is null)
    ) from visits),
    'audience',(select jsonb_build_object(
      'identified',count(*),
      'new',count(*) filter (where first_seen>=starts),
      'returning',count(*) filter (where first_seen<starts),
      'repeat',count(*) filter (where visits>1)
    ) from browsers),
    'actions',(select jsonb_build_object(
      'pricing',count(distinct session_id) filter(where kind='pricing'),
      'demo',count(distinct session_id) filter(where kind='demo'),
      'signup',count(distinct session_id) filter(where kind='signup'),
      'inquiry',count(distinct session_id) filter(where kind='inquiry')
    ) from events),
    'daily',(select jsonb_agg(jsonb_build_object('day',c.visit_day,'sessions',coalesce(d.sessions,0),
      'pageviews',coalesce(d.pageviews,0),'returning',coalesce(d.revisits,0)) order by c.visit_day)
      from calendar c left join daily d using(visit_day)),
    'hours',coalesce((select jsonb_agg(to_jsonb(h)) from hours h),'[]'::jsonb),
    'cities',coalesce((select jsonb_agg(to_jsonb(c) order by c.sessions desc,c.country,c.region,c.city) from cities c),'[]'::jsonb),
    'groups',coalesce((select jsonb_object_agg(key,data) from (
      select key,jsonb_agg(to_jsonb(r)-'key'-'rank' order by rank) data from ranked r where rank<=15 group by key
    ) grouped),'{}'::jsonb),
    'pages',coalesce((select jsonb_agg(to_jsonb(p) order by p.pageviews desc,p.label) from top_pages p),'[]'::jsonb),
    'recent',coalesce((select jsonb_agg(to_jsonb(r) order by r.started_at desc) from recent r),'[]'::jsonb)
  ) into report;
  return report;
end $$;

create function public.purge_site_traffic() returns void language plpgsql set search_path = public, pg_temp as $$
begin
  delete from public.site_traffic_sessions where started_at < now()-interval '90 days';
  delete from public.site_traffic_browsers where last_seen < now()-interval '90 days';
end $$;

revoke all on function public.record_site_traffic(uuid,text,text,uuid,uuid,boolean,jsonb,integer),
  public.site_traffic_report(integer,text),public.purge_site_traffic() from public,anon,authenticated;
grant execute on function public.record_site_traffic(uuid,text,text,uuid,uuid,boolean,jsonb,integer),
  public.site_traffic_report(integer,text),public.purge_site_traffic() to service_role;

commit;
