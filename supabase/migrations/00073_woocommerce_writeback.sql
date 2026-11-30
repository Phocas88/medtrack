begin;

create table public.woocommerce_sync_accounts (
  connection_id uuid primary key references public.woocommerce_connections(id),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  base_url text not null,
  encrypted_key text not null,
  publish_stock boolean not null default false,
  publish_fulfillment boolean not null default false
);
alter table public.woocommerce_sync_accounts enable row level security;
revoke all on public.woocommerce_sync_accounts from public,anon,authenticated;
grant select,insert,update on public.woocommerce_sync_accounts to service_role;
grant select(connection_id,tenant_id,base_url,publish_stock,publish_fulfillment) on public.woocommerce_sync_accounts to authenticated;
create policy woocommerce_sync_account_read on public.woocommerce_sync_accounts for select to authenticated using
 (tenant_id=(select public.get_tenant_id()) and (select public.suite_has_access('commerce')));
create trigger enforce_tenant_relations before insert or update on public.woocommerce_sync_accounts
 for each row execute function public.enforce_tenant_relations();

create table public.woocommerce_stock_mappings (
  connection_id uuid not null references public.woocommerce_sync_accounts(connection_id),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  product_id uuid not null references public.products(id),
  remote_product bigint not null check(remote_product>0),
  remote_variation bigint not null default 0 check(remote_variation>=0),
  primary key(connection_id,product_id),unique(connection_id,remote_product,remote_variation)
);
create index woo_stock_mappings_product_idx on public.woocommerce_stock_mappings(tenant_id,product_id);

create table public.woocommerce_outbound_jobs (
  connection_id uuid not null references public.woocommerce_sync_accounts(connection_id),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null check(kind in ('stock','shipment')),
  resource_id uuid not null,
  state text not null default 'pending' check(state in ('pending','claimed','done','failed')),
  revision integer not null default 1,
  retries integer not null default 0,
  claim_id uuid,
  claimed_at timestamptz,
  failure text,
  updated_at timestamptz not null default now(),
  primary key(connection_id,kind,resource_id)
);
create index woo_outbound_jobs_due_idx on public.woocommerce_outbound_jobs(state,updated_at);
do $$ declare tbl text; begin
  foreach tbl in array array['woocommerce_stock_mappings','woocommerce_outbound_jobs'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from public,anon,authenticated',tbl);
    execute format('grant select on public.%I to authenticated',tbl);
    execute format('create policy woo_writeback_read on public.%I for select to authenticated using
      (tenant_id=(select public.get_tenant_id()) and (select public.suite_has_access(''commerce'')))',tbl);
  end loop;
end $$;

create function public.queue_woo_writeback(p_tenant uuid,p_connection uuid,p_kind text,p_resource uuid) returns void
language sql set search_path=public,pg_temp as $$
  insert into woocommerce_outbound_jobs(tenant_id,connection_id,kind,resource_id)
  values(p_tenant,p_connection,p_kind,p_resource)
  on conflict(connection_id,kind,resource_id) do update set
    state=case when woocommerce_outbound_jobs.state='claimed' then 'claimed' else 'pending' end,
    revision=woocommerce_outbound_jobs.revision+1,retries=0,failure=null,updated_at=now()
$$;

create function public.enqueue_woo_stock(p_tenant uuid,p_product uuid) returns void
language sql set search_path=public,pg_temp as $$
  select public.queue_woo_writeback(p_tenant,a.connection_id,'stock',p_product)
  from woocommerce_stock_mappings m join woocommerce_sync_accounts a on a.connection_id=m.connection_id
    and a.tenant_id=m.tenant_id and a.publish_stock
  where m.tenant_id=p_tenant and m.product_id=p_product
$$;

create or replace function public.queue_inventory_change() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare changed jsonb; product_id_changed uuid; tid uuid;
begin
  changed:=case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;
  tid:=(changed->>'tenant_id')::uuid;
  if tg_table_name='sales_orders' then
    for product_id_changed in select distinct product_id from sales_order_lines
      where order_id=(changed->>'id')::uuid and tenant_id=tid order by product_id
    loop
      perform public.enqueue_shopify_stock(tid,product_id_changed);
      perform public.enqueue_woo_stock(tid,product_id_changed);
    end loop;
  else
    if tg_table_name='quarantine_holds' then
      select product_id into product_id_changed from lots where id=(changed->>'lot_id')::uuid and tenant_id=tid;
    elsif tg_table_name='products' then product_id_changed:=(changed->>'id')::uuid;
    else product_id_changed:=(changed->>'product_id')::uuid;
    end if;
    perform public.enqueue_shopify_stock(tid,product_id_changed);
    perform public.enqueue_woo_stock(tid,product_id_changed);
    if tg_op='UPDATE' and tg_table_name='sales_order_lines' then
      if old.product_id is distinct from new.product_id then
        perform public.enqueue_woo_stock(old.tenant_id,old.product_id);
      end if;
    end if;
  end if;
  return null;
end $$;

create function public.enqueue_woo_reservation_or_serial() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_op='DELETE' then perform public.enqueue_woo_stock(old.tenant_id,old.product_id);
  else perform public.enqueue_woo_stock(new.tenant_id,new.product_id);
  end if;
  return null;
end $$;
create trigger enqueue_woo_reservation after insert or update or delete on public.order_reservations
  for each row execute function public.enqueue_woo_reservation_or_serial();
create trigger enqueue_woo_serial after insert or update of is_shipped or delete on public.serial_numbers
  for each row execute function public.enqueue_woo_reservation_or_serial();

create function public.enqueue_woo_shipment() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare linked_order uuid;
begin
  if tg_table_name='shipment_cartons' then
    select order_id into linked_order from shipments where tenant_id=new.tenant_id and id=new.shipment_id;
  else linked_order:=new.order_id;
  end if;
  perform public.queue_woo_writeback(new.tenant_id,i.connection_id,'shipment',linked_order)
  from woocommerce_imports i join woocommerce_sync_accounts a on a.connection_id=i.connection_id
    and a.tenant_id=i.tenant_id and a.publish_fulfillment
  where i.tenant_id=new.tenant_id and i.order_id=linked_order;
  return new;
end $$;
create trigger enqueue_woo_shipment after insert or update of tracking_number on public.shipments
 for each row execute function public.enqueue_woo_shipment();
create trigger enqueue_woo_carton after insert or update of tracking_number on public.shipment_cartons
 for each row execute function public.enqueue_woo_shipment();

create function public.save_woo_stock_mapping(p_connection uuid,p_product uuid,p_remote bigint,p_variation bigint default 0) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('commerce');
begin
  if public.get_user_role() is distinct from 'admin' then raise exception 'Administrator required'; end if;
  if not exists(select 1 from woocommerce_sync_accounts where tenant_id=tid and connection_id=p_connection)
    or not exists(select 1 from products where tenant_id=tid and id=p_product and not is_archived) then
    raise exception 'Connect a store and select an active Invexiqs product';
  end if;
  if p_remote is null then
    delete from woocommerce_stock_mappings where tenant_id=tid and connection_id=p_connection and product_id=p_product;
    return;
  end if;
  insert into woocommerce_stock_mappings(tenant_id,connection_id,product_id,remote_product,remote_variation)
    values(tid,p_connection,p_product,p_remote,coalesce(p_variation,0))
    on conflict(connection_id,product_id) do update set remote_product=excluded.remote_product,remote_variation=excluded.remote_variation;
  perform public.queue_woo_writeback(tid,p_connection,'stock',p_product);
end $$;

create function public.retry_woo_writeback(p_connection uuid,p_kind text,p_resource uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('commerce');
begin
  if not exists(select 1 from woocommerce_outbound_jobs where tenant_id=tid and connection_id=p_connection and kind=p_kind
    and resource_id=p_resource) then raise exception 'Sync job unavailable'; end if;
  perform public.queue_woo_writeback(tid,p_connection,p_kind,p_resource);
end $$;

create function public.queue_woo_store_sync(p_tenant uuid,p_connection uuid) returns void
language plpgsql set search_path=public,pg_temp as $$
begin
  perform public.queue_woo_writeback(p_tenant,p_connection,'stock',m.product_id)
    from woocommerce_stock_mappings m join woocommerce_sync_accounts a using(connection_id)
    where m.tenant_id=p_tenant and m.connection_id=p_connection and a.publish_stock;
  perform public.queue_woo_writeback(p_tenant,p_connection,'shipment',i.order_id)
    from woocommerce_imports i join woocommerce_sync_accounts a using(connection_id)
    where i.tenant_id=p_tenant and i.connection_id=p_connection and a.publish_fulfillment and i.order_id is not null
      and exists(select 1 from shipments s where s.tenant_id=p_tenant and s.order_id=i.order_id);
end $$;

create function public.claim_woo_outbound_jobs(p_limit integer default 10,p_tenant uuid default null,p_connection uuid default null)
returns table(connection_id uuid,tenant_id uuid,kind text,resource_id uuid,revision integer,claim_id uuid,
  base_url text,encrypted_key text,payload jsonb)
language sql security definer set search_path=public,pg_temp as $$
  with due as (
    select j.connection_id,j.kind,j.resource_id from woocommerce_outbound_jobs j
    join woocommerce_connections c on c.id=j.connection_id and c.tenant_id=j.tenant_id and c.enabled
    join woocommerce_sync_accounts a on a.connection_id=c.id and a.tenant_id=c.tenant_id
    where public.suite_workspace_available(j.tenant_id,'commerce')
      and (p_tenant is null or j.tenant_id=p_tenant) and (p_connection is null or j.connection_id=p_connection)
      and ((j.kind='stock' and a.publish_stock) or (j.kind='shipment' and a.publish_fulfillment))
      and (j.state='pending' or (j.state='claimed' and j.claimed_at<now()-interval '2 minutes'))
      and (j.retries=0 or j.updated_at<now()-interval '5 minutes')
    order by j.updated_at limit greatest(1,least(p_limit,40)) for update of j skip locked
  ), claimed as (
    update woocommerce_outbound_jobs j set state='claimed',claim_id=gen_random_uuid(),claimed_at=now()
    from due where row(j.connection_id,j.kind,j.resource_id)=row(due.connection_id,due.kind,due.resource_id)
    returning j.*
  )
  select j.connection_id,j.tenant_id,j.kind,j.resource_id,j.revision,j.claim_id,a.base_url,a.encrypted_key,
    case when j.kind='stock' then (
      select jsonb_build_object('remoteProduct',m.remote_product,'remoteVariation',m.remote_variation,'sku',p.sku,
        'quantity',greatest(0,b.on_hand-greatest(b.reserved_other,
          (select coalesce(sum(greatest(l.quantity_ordered-coalesce(l.quantity_shipped,0),0)),0)
           from sales_order_lines l join sales_orders o on o.id=l.order_id and o.tenant_id=l.tenant_id
           where o.tenant_id=j.tenant_id and l.product_id=j.resource_id and o.status in ('confirmed','picking')))))
      from woocommerce_stock_mappings m join products p on p.id=m.product_id and p.tenant_id=m.tenant_id
      cross join lateral public.product_shipping_balance(j.tenant_id,j.resource_id,null) b
      where m.connection_id=j.connection_id and m.tenant_id=j.tenant_id and m.product_id=j.resource_id
    ) else (
      select jsonb_build_object('externalId',i.external_id,'completed',o.status='shipped','tracking',coalesce((
        select jsonb_agg(distinct t.number) from (
          select nullif(s.tracking_number,'') number from shipments s where s.tenant_id=j.tenant_id and s.order_id=j.resource_id
          union all select nullif(c.tracking_number,'') from shipments s join shipment_cartons c
            on c.shipment_id=s.id and c.tenant_id=s.tenant_id where s.tenant_id=j.tenant_id and s.order_id=j.resource_id
        ) t where t.number is not null),'[]'))
      from woocommerce_imports i join sales_orders o on o.id=i.order_id and o.tenant_id=i.tenant_id
      where i.connection_id=j.connection_id and i.tenant_id=j.tenant_id and i.order_id=j.resource_id
    ) end
  from claimed j join woocommerce_sync_accounts a on a.connection_id=j.connection_id and a.tenant_id=j.tenant_id
$$;

create function public.finish_woo_outbound_job(p_claim uuid,p_revision integer,p_error text) returns void
language sql security definer set search_path=public,pg_temp as $$
 update woocommerce_outbound_jobs set state=case when revision<>p_revision then 'pending'
   when p_error is null then 'done' when retries>=4 then 'failed' else 'pending' end,
   claim_id=null,claimed_at=null,retries=case when revision=p_revision and p_error is not null then retries+1 else 0 end,
   failure=case when revision=p_revision then left(p_error,200) end,updated_at=now()
 where claim_id=p_claim and state='claimed'
$$;

revoke all on function public.queue_woo_writeback(uuid,uuid,text,uuid),public.enqueue_woo_stock(uuid,uuid),
  public.enqueue_woo_reservation_or_serial(),public.enqueue_woo_shipment(),
  public.save_woo_stock_mapping(uuid,uuid,bigint,bigint),public.retry_woo_writeback(uuid,text,uuid),
  public.queue_woo_store_sync(uuid,uuid),public.claim_woo_outbound_jobs(integer,uuid,uuid),public.finish_woo_outbound_job(uuid,integer,text)
  from public,anon,authenticated;
grant execute on function public.save_woo_stock_mapping(uuid,uuid,bigint,bigint),public.retry_woo_writeback(uuid,text,uuid) to authenticated;
grant execute on function public.queue_woo_store_sync(uuid,uuid),public.claim_woo_outbound_jobs(integer,uuid,uuid),
 public.finish_woo_outbound_job(uuid,integer,text) to service_role;
commit;
