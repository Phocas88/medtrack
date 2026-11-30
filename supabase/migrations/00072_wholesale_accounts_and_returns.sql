begin;

create table public.commerce_account_terms (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid primary key references public.customers(id) on delete cascade,
  net_days integer not null check(net_days between 0 and 120)
);
create table public.commerce_invoices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  order_id uuid not null unique references public.sales_orders(id),
  customer_id uuid not null references public.customers(id),
  invoice_number bigint generated always as identity,
  issued_on date not null,
  due_on date not null,
  net_days integer not null,
  currency text not null check(currency ~ '^[A-Z]{3}$'),
  subtotal numeric(16,2) not null,
  tax numeric(16,2) not null,
  lines jsonb not null,
  created_at timestamptz not null default now()
);
create index commerce_invoices_customer_idx on public.commerce_invoices(tenant_id,customer_id);
create table public.commerce_invoice_payments (
  id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  invoice_id uuid not null references public.commerce_invoices(id),
  amount numeric(16,2) not null check(amount>0),
  reference text not null check(length(trim(reference)) between 1 and 120),
  recorded_by uuid not null references public.users(id),
  created_at timestamptz not null default now()
);
create index commerce_invoice_payments_invoice_idx on public.commerce_invoice_payments(invoice_id);
create table public.commerce_return_requests (
  id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid not null references public.customers(id),
  order_id uuid not null references public.sales_orders(id),
  product_id uuid not null references public.products(id),
  quantity integer not null check(quantity>0),
  reason text not null check(length(trim(reason)) between 1 and 500),
  status text not null default 'requested' check(status in ('requested','accepted','received','declined')),
  return_id uuid references public.returns(id),
  credit numeric(16,2) not null default 0,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.users(id)
);
create index commerce_return_requests_order_idx on public.commerce_return_requests(tenant_id,order_id,product_id);
do $$ declare tbl text; begin
  foreach tbl in array array['commerce_account_terms','commerce_invoices','commerce_invoice_payments','commerce_return_requests'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from public,anon,authenticated',tbl);
    execute format('grant select on public.%I to authenticated',tbl);
    execute format('create policy commerce_account_read on public.%I for select to authenticated using
      (tenant_id=(select public.get_tenant_id()) and (select public.suite_has_access(''commerce'')))',tbl);
    execute format('create trigger enforce_tenant_relations before insert or update on public.%I
      for each row execute function public.enforce_tenant_relations()',tbl);
  end loop;
end $$;

create function public.save_commerce_terms(p_customer uuid,p_days integer) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('commerce');
begin
  if public.get_user_role() is distinct from 'admin' then raise exception 'Administrator required'; end if;
  if not exists(select 1 from customers where id=p_customer and tenant_id=tid and not is_archived) then raise exception 'Customer unavailable'; end if;
  if p_days is null then delete from commerce_account_terms where tenant_id=tid and customer_id=p_customer;
  else insert into commerce_account_terms(tenant_id,customer_id,net_days) values(tid,p_customer,p_days)
    on conflict(customer_id) do update set net_days=excluded.net_days where commerce_account_terms.tenant_id=tid;
  end if;
end $$;

create function public.commerce_invoice_totals(p_invoice commerce_invoices)
returns jsonb language sql stable set search_path=public,pg_temp as $$
  select to_jsonb(p_invoice)||jsonb_build_object('paid',p.paid,'credit',r.credit,
    'balance',greatest(p_invoice.subtotal+p_invoice.tax-p.paid-r.credit,0),
    'customer_credit',greatest(p.paid+r.credit-p_invoice.subtotal-p_invoice.tax,0))
  from lateral(select coalesce(sum(amount),0) paid from commerce_invoice_payments
    where tenant_id=p_invoice.tenant_id and invoice_id=p_invoice.id) p
  cross join lateral(select coalesce(sum(credit),0) credit from commerce_return_requests
    where tenant_id=p_invoice.tenant_id and order_id=p_invoice.order_id and status='received') r
$$;

create function public.issue_commerce_invoice(p_order uuid) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('commerce'); order_row sales_orders; inv uuid; term integer;
  total numeric; invoice_lines jsonb; curr text; tax_rate numeric;
begin
  select * into order_row from sales_orders where id=p_order and tenant_id=tid for update;
  if not found or order_row.status is distinct from 'shipped' or order_row.order_number not like 'WEB-%' then
    raise exception 'Choose a fulfilled wholesale portal order';
  end if;
  select id into inv from commerce_invoices where tenant_id=tid and order_id=p_order;
  if found then return inv; end if;
  select net_days into term from commerce_account_terms where tenant_id=tid and customer_id=order_row.customer_id;
  if not found then raise exception 'Set invoice terms for this customer first'; end if;
  select jsonb_agg(jsonb_build_object('sku',p.sku,'name',p.name,'quantity',l.quantity_shipped,'unit_price',l.unit_price) order by l.id),
    round(sum(l.quantity_shipped*l.unit_price),2) into invoice_lines,total
    from sales_order_lines l join products p on p.id=l.product_id and p.tenant_id=l.tenant_id
    where l.tenant_id=tid and l.order_id=p_order and l.quantity_shipped>0;
  if total is null then raise exception 'The order has no fulfilled lines'; end if;
  select coalesce(nullif(upper(settings->>'currency'),''),'USD'),coalesce((settings->>'sales_tax_rate')::numeric,0)
    into curr,tax_rate from tenants where id=tid;
  if tax_rate not between 0 and 1 then raise exception 'Configure a valid workspace sales tax rate'; end if;
  insert into commerce_invoices(tenant_id,order_id,customer_id,issued_on,due_on,net_days,currency,subtotal,tax,lines)
    values(tid,p_order,order_row.customer_id,current_date,current_date+term,term,curr,total,round(total*tax_rate,2),invoice_lines)
    returning id into inv;
  update commerce_return_requests r set credit=round(r.quantity*price.unit_price*(1+tax_rate),2)
  from (select product_id,sum(quantity_shipped*unit_price)/nullif(sum(quantity_shipped),0) unit_price
    from sales_order_lines where order_id=p_order and tenant_id=tid and quantity_shipped>0 group by product_id) price
  where r.tenant_id=tid and r.order_id=p_order and r.status='received' and r.product_id=price.product_id;
  return inv;
end $$;

create function public.record_commerce_invoice_payment(p_id uuid,p_invoice uuid,p_amount numeric,p_reference text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('commerce'); inv commerce_invoices; paid commerce_invoice_payments;
begin
  select * into inv from commerce_invoices where id=p_invoice and tenant_id=tid;
  if not found then raise exception 'Invoice unavailable'; end if;
  perform 1 from sales_orders where id=inv.order_id and tenant_id=tid for update;
  select * into paid from commerce_invoice_payments where id=p_id and tenant_id=tid;
  if found then
    if paid.invoice_id<>p_invoice then raise exception 'Payment request already used'; end if;
    return public.commerce_invoice_totals(inv);
  end if;
  if p_amount is null or round(p_amount,2)<=0 or round(p_amount,2)>(public.commerce_invoice_totals(inv)->>'balance')::numeric then
    raise exception 'Payment must be positive and within the invoice balance';
  end if;
  insert into commerce_invoice_payments(id,tenant_id,invoice_id,amount,reference,recorded_by)
    values(p_id,tid,p_invoice,p_amount,trim(p_reference),auth.uid());
  return public.commerce_invoice_totals(inv);
end $$;

create function public.commerce_invoices_for_workspace() returns setof jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select public.commerce_invoice_totals(i) from commerce_invoices i
    where i.tenant_id=public.require_suite_access('commerce') order by i.created_at desc limit 100
$$;

create function public.portal_commerce_account(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.portal_eligible_tenant(p_customer); terms integer;
begin
  if tid is null then raise exception 'Portal access required' using errcode='42501'; end if;
  if not public.suite_workspace_available(tid,'commerce') then return jsonb_build_object('enabled',false); end if;
  select net_days into terms from commerce_account_terms where tenant_id=tid and customer_id=p_customer;
  return jsonb_build_object('enabled',true,'netDays',terms,'invoices',(
    select coalesce(jsonb_agg(i.invoice order by i.created_at desc),'[]') from (
      select public.commerce_invoice_totals(i)-array['tenant_id','customer_id'] invoice,i.created_at from commerce_invoices i
      where i.tenant_id=tid and i.customer_id=p_customer order by i.created_at desc limit 100
    ) i),'returns',(
    select coalesce(jsonb_agg(to_jsonb(r)-array['tenant_id','customer_id','reviewed_by'] order by r.created_at desc),'[]')
    from (select * from commerce_return_requests where tenant_id=tid and customer_id=p_customer order by created_at desc limit 100) r));
end $$;

create function public.portal_reorder_lines(p_customer uuid,p_order uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.portal_eligible_tenant(p_customer); result jsonb; curated boolean;
begin
  if tid is null or not public.suite_workspace_available(tid,'commerce') then raise exception 'Commerce portal required' using errcode='42501'; end if;
  if not exists(select 1 from sales_orders where id=p_order and tenant_id=tid and customer_id=p_customer) then raise exception 'Order unavailable'; end if;
  select s.curated into curated from commerce_storefronts s where tenant_id=tid;
  select coalesce(jsonb_agg(jsonb_build_object('quantity',l.quantity,'available',not p.is_archived and
      (not coalesce(curated,false) or exists(select 1 from commerce_catalog_products c where c.tenant_id=tid and c.product_id=p.id)),
    'product',jsonb_build_object('id',p.id,'sku',p.sku,'name',p.name,'unit_of_measure',p.unit_of_measure,
      'price',public.portal_product_base_price(tid,p_customer,p.id,p.price),
      'breaks',coalesce((select jsonb_agg(jsonb_build_object('quantity',v.minimum_quantity,'price',v.unit_price) order by v.minimum_quantity)
        from commerce_volume_prices v where v.tenant_id=tid and v.customer_id=p_customer and v.product_id=p.id),'[]')
    )) order by p.sku),'[]') into result
  from (select product_id,sum(quantity_ordered)::integer quantity from sales_order_lines l where l.tenant_id=tid and l.order_id=p_order group by product_id) l
    join products p on p.id=l.product_id and p.tenant_id=tid;
  return result;
end $$;

create function public.request_portal_return(p_request uuid,p_customer uuid,p_order uuid,p_product uuid,p_quantity integer,p_reason text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.portal_eligible_tenant(p_customer); available integer;
begin
  if tid is null or not public.suite_workspace_available(tid,'commerce') then raise exception 'Commerce portal required' using errcode='42501'; end if;
  perform 1 from sales_orders where id=p_order and tenant_id=tid and customer_id=p_customer for update;
  if not found then raise exception 'Order unavailable'; end if;
  if exists(select 1 from commerce_return_requests where id=p_request and tenant_id=tid and customer_id=p_customer and order_id=p_order) then return p_request; end if;
  select coalesce(sum(quantity_shipped),0) into available from sales_order_lines where tenant_id=tid and order_id=p_order and product_id=p_product;
  available:=available-(select coalesce(sum(quantity),0) from commerce_return_requests
    where tenant_id=tid and order_id=p_order and product_id=p_product and status<>'declined');
  if p_quantity is null or p_quantity not between 1 and available then raise exception 'Return quantity exceeds the eligible shipped units'; end if;
  insert into commerce_return_requests(id,tenant_id,customer_id,order_id,product_id,quantity,reason)
    values(p_request,tid,p_customer,p_order,p_product,p_quantity,trim(p_reason));
  return p_request;
end $$;

create function public.commerce_return_lots(p_request uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x) order by x.lot_number),'[]') from (
   select l.id,l.lot_number,sum(sl.quantity)-coalesce((
     select sum(rl.quantity) from commerce_return_requests seen join return_lines rl on rl.return_id=seen.return_id and rl.tenant_id=seen.tenant_id
       where seen.tenant_id=r.tenant_id and seen.order_id=r.order_id and seen.product_id=r.product_id and rl.lot_id=l.id
   ),0) available
   from commerce_return_requests r join shipments s on s.order_id=r.order_id and s.tenant_id=r.tenant_id
   join shipment_lines sl on sl.shipment_id=s.id and sl.tenant_id=r.tenant_id and sl.product_id=r.product_id
   join lots l on l.id=sl.lot_id and l.tenant_id=r.tenant_id
   where r.id=p_request and r.tenant_id=public.require_suite_access('commerce') group by l.id,l.lot_number,r.tenant_id,r.order_id,r.product_id
 ) x where x.available>0
$$;

create function public.review_portal_return(p_request uuid,p_action text,p_lots jsonb default null,p_disposition text default 'restock')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('commerce'); item commerce_return_requests; posted jsonb; credit_amount numeric:=0;
 effective_unit_price numeric; inv commerce_invoices; return_lines_json jsonb; choices jsonb;
begin
  select * into item from commerce_return_requests where id=p_request and tenant_id=tid;
  if not found then raise exception 'Return request unavailable'; end if;
  perform 1 from sales_orders where id=item.order_id and tenant_id=tid for update;
  select * into item from commerce_return_requests where id=p_request and tenant_id=tid for update;
  if p_action='receive' and item.status='received' then return to_jsonb(item); end if;
  if p_action='accept' and item.status='requested' then
    update commerce_return_requests set status='accepted',reviewed_by=auth.uid(),reviewed_at=now() where id=p_request returning * into item;
  elsif p_action='decline' and item.status in ('requested','accepted') then
    update commerce_return_requests set status='declined',reviewed_by=auth.uid(),reviewed_at=now() where id=p_request returning * into item;
  elsif p_action='receive' and item.status='accepted' then
    if p_disposition is null or p_disposition not in ('restock','quarantine','destroy')
      or jsonb_typeof(p_lots) is distinct from 'array' or jsonb_array_length(p_lots) not between 1 and 100 then
      raise exception 'Choose original shipment lots and an inspection disposition';
    end if;
    choices:=public.commerce_return_lots(p_request);
    if exists(select 1 from jsonb_to_recordset(p_lots) a(lot_id uuid,quantity integer)
      left join jsonb_to_recordset(choices) c(id uuid,available integer) on c.id=a.lot_id
      where c.id is null or a.quantity is null or a.quantity not between 1 and c.available)
      or (select count(distinct x.lot_id) from jsonb_to_recordset(p_lots) x(lot_id uuid))<>jsonb_array_length(p_lots)
      or (select sum(x.quantity) from jsonb_to_recordset(p_lots) x(quantity integer))<>item.quantity then
      raise exception 'Allocate the return quantity across its original shipment lots';
    end if;
    select jsonb_agg(jsonb_build_object('lot_id',a.lot_id,'product_id',item.product_id,'quantity',a.quantity,'disposition',p_disposition))
      into return_lines_json from jsonb_to_recordset(p_lots) a(lot_id uuid,quantity integer);
    posted:=public.process_return(gen_random_uuid(),jsonb_build_object('return_type','customer_return','customer_id',item.customer_id,
      'reason',item.reason,'lines',return_lines_json));
    select * into inv from commerce_invoices where order_id=item.order_id and tenant_id=tid;
    if found then
      select sum(quantity_shipped*unit_price)/nullif(sum(quantity_shipped),0) into effective_unit_price from sales_order_lines
        where tenant_id=tid and order_id=item.order_id and product_id=item.product_id;
      credit_amount:=round(coalesce(effective_unit_price,0)*item.quantity*(1+coalesce(inv.tax/nullif(inv.subtotal,0),0)),2);
    end if;
    update commerce_return_requests set status='received',reviewed_by=auth.uid(),reviewed_at=now(),
      return_id=(posted->>'return_id')::uuid,credit=credit_amount where id=p_request returning * into item;
  else raise exception 'Return status does not allow this action';
  end if;
  return to_jsonb(item);
end $$;

revoke all on function public.save_commerce_terms(uuid,integer),public.commerce_invoice_totals(commerce_invoices),
  public.issue_commerce_invoice(uuid),public.record_commerce_invoice_payment(uuid,uuid,numeric,text),
  public.commerce_invoices_for_workspace(),public.portal_commerce_account(uuid),public.portal_reorder_lines(uuid,uuid),
  public.request_portal_return(uuid,uuid,uuid,uuid,integer,text),public.commerce_return_lots(uuid),public.review_portal_return(uuid,text,jsonb,text)
  from public,anon,authenticated;
grant execute on function public.save_commerce_terms(uuid,integer),public.issue_commerce_invoice(uuid),
  public.record_commerce_invoice_payment(uuid,uuid,numeric,text),public.commerce_invoices_for_workspace(),
  public.portal_commerce_account(uuid),public.portal_reorder_lines(uuid,uuid),public.request_portal_return(uuid,uuid,uuid,uuid,integer,text),
  public.commerce_return_lots(uuid),public.review_portal_return(uuid,text,jsonb,text) to authenticated;
commit;
