begin;

create function public.end_demo_workspace(p_user_id uuid) returns boolean
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  ended_at timestamptz;
  demo_tenant uuid;
begin
  update public.demo_workspaces d set expires_at=least(d.expires_at,now())
  from public.tenants t, auth.users a
  where d.user_id=p_user_id and t.id=d.tenant_id and a.id=d.user_id
    and t.slug='public-demo-'||d.user_id::text and t.settings->'is_demo'='true'::jsonb
    and a.email ~ '^demo-[0-9a-f]{32}@public-demo[.]wms[.]local$'
    and a.raw_app_meta_data ? 'invexiqs_demo_until'
  returning d.tenant_id,d.expires_at into demo_tenant,ended_at;
  if not found then return false; end if;

  -- Align add-on entitlements and the authenticated session with the warehouse access cutoff.
  update public.tenant_billing set trial_ends_at=ended_at
  where tenant_id=demo_tenant and status='trialing' and trial_ends_at>ended_at;

  update auth.users
  set raw_app_meta_data=jsonb_set(raw_app_meta_data,'{invexiqs_demo_until}',to_jsonb(ended_at))
  where id=p_user_id;
  return true;
end;
$$;

revoke all on function public.end_demo_workspace(uuid) from public,anon,authenticated;
grant execute on function public.end_demo_workspace(uuid) to service_role;

commit;
