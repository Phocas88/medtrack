begin;

create table public.purchase_approval_templates (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  step integer not null check(step between 1 and 10),
  label text not null check(length(trim(label)) between 1 and 60),
  approver_role text not null check(approver_role in ('manager','admin')),
  minimum_amount numeric(14,4) not null default 0 check(minimum_amount>=0),
  primary key(tenant_id,step)
);

alter table public.purchase_orders add column approval_round integer not null default 0;
create table public.purchase_approval_steps (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  purchase_order_id uuid not null references public.purchase_orders(id) on delete cascade,
  round integer not null check(round>0),
  step integer not null,
  label text not null,
  approver_role text not null check(approver_role in ('manager','admin')),
  decision text check(decision in ('approved','rejected')),
  decided_by uuid references public.users(id),
  decided_at timestamptz,
  primary key(purchase_order_id,round,step)
);
create index purchase_approval_steps_tenant_idx on public.purchase_approval_steps(tenant_id,purchase_order_id);

create table public.supplier_invoices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  po_id uuid not null references public.purchase_orders(id),
  supplier_id uuid not null references public.suppliers(id),
  invoice_number text not null check(length(trim(invoice_number)) between 1 and 80),
  invoice_date date not null,
  due_date date not null check(due_date>=invoice_date),
  currency text not null check(currency ~ '^[A-Z]{3}$'),
  lines jsonb not null,
  subtotal numeric(16,4) not null,
  tax numeric(14,4) not null check(tax>=0),
  status text not null default 'pending' check(status in ('pending','exception','approved','exported','void')),
  differences jsonb not null default '[]',
  note text check(length(note)<=500),
  approval_reason text check(length(approval_reason)<=500),
  approved_by uuid references public.users(id),
  approved_at timestamptz,
  created_by uuid not null references public.users(id),
  created_at timestamptz not null default now()
);
create unique index supplier_invoice_number_idx on public.supplier_invoices(tenant_id,supplier_id,lower(invoice_number));
create index supplier_invoices_order_idx on public.supplier_invoices(tenant_id,po_id,status);

do $$ declare tbl text; begin
  foreach tbl in array array['purchase_approval_templates','purchase_approval_steps','supplier_invoices'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from public,anon,authenticated',tbl);
    execute format('grant select on public.%I to authenticated',tbl);
    execute format('create policy purchasing_access on public.%I for select to authenticated
      using (tenant_id=(select public.get_tenant_id()) and (select public.suite_has_access(''purchasing'')))',tbl);
    execute format('create trigger enforce_tenant_relations before insert or update on public.%I
      for each row execute function public.enforce_tenant_relations()',tbl);
  end loop;
end $$;

create function public.set_purchase_approval_steps(p_steps jsonb) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('purchasing');
begin
  if public.get_user_role() is distinct from 'admin' then raise exception 'Administrator required'; end if;
  if jsonb_typeof(p_steps) is distinct from 'array' or jsonb_array_length(p_steps)>10 then
    raise exception 'An approval workflow can have up to 10 steps';
  end if;
  perform 1 from tenants where id=tid for no key update;
  delete from purchase_approval_templates where tenant_id=tid;
  insert into purchase_approval_templates(tenant_id,step,label,approver_role,minimum_amount)
  select tid,row.ord::integer,trim(row.value->>'label'),row.value->>'approver_role',
    coalesce((row.value->>'minimum_amount')::numeric,0)
  from jsonb_array_elements(p_steps) with ordinality as row(value,ord);
end $$;

create function public.capture_purchase_approval_steps() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare subtotal numeric;
begin
  if new.approval_round is distinct from old.approval_round then raise exception 'Approval round is maintained by the system'; end if;
  if new.status='pending_approval' and old.status='draft' and public.suite_workspace_available(new.tenant_id,'purchasing') then
    select sum(quantity_ordered*unit_cost) into subtotal
      from po_lines where tenant_id=new.tenant_id and po_id=new.id;
    if subtotal is null then raise exception 'Add purchase order lines before submitting'; end if;
    new.approval_round:=old.approval_round+1;
    insert into purchase_approval_steps(tenant_id,purchase_order_id,round,step,label,approver_role)
      select new.tenant_id,new.id,new.approval_round,t.step,t.label,t.approver_role
      from purchase_approval_templates t where t.tenant_id=new.tenant_id and subtotal>=t.minimum_amount;
  end if;
  return new;
end $$;

create trigger capture_purchase_approval_steps before update on public.purchase_orders
  for each row execute function public.capture_purchase_approval_steps();

create function public.enforce_purchase_approval_steps() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.status='approved' and old.status is distinct from 'approved' and exists (
    select 1 from purchase_approval_steps s where s.tenant_id=new.tenant_id and s.purchase_order_id=new.id
      and s.round=old.approval_round and s.decision is distinct from 'approved'
  ) then raise exception 'Complete the current approval steps first'; end if;
  return new;
end $$;

create trigger enforce_purchase_approval_steps before update on public.purchase_orders
  for each row execute function public.enforce_purchase_approval_steps();

create function public.decide_purchase_order(p_purchase uuid,p_approve boolean)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_warehouse_manager(); po purchase_orders; active_step purchase_approval_steps; separate boolean;
begin
  select * into po from purchase_orders where tenant_id=tid and id=p_purchase for update;
  if not found or po.status is distinct from 'pending_approval' or p_approve is null then
    raise exception 'Purchase order is no longer awaiting approval';
  end if;
  select * into active_step from purchase_approval_steps where tenant_id=tid and purchase_order_id=po.id
    and round=po.approval_round and decision is null order by step limit 1;
  if found then
    perform public.require_suite_access('purchasing');
    select separate_approver into separate from purchase_approval_rules where tenant_id=tid;
    if separate and (po.created_by is null or po.created_by=auth.uid()) then
      raise exception 'A different user must approve this purchase order';
    end if;
    if active_step.approver_role='admin' and public.get_user_role() is distinct from 'admin' then
      raise exception 'An administrator must decide this approval step';
    end if;
    if exists(select 1 from purchase_approval_steps where purchase_order_id=po.id
      and round=po.approval_round and decided_by=auth.uid()) then
      raise exception 'A different approver must decide each step';
    end if;
    update purchase_approval_steps set decision=case when p_approve then 'approved' else 'rejected' end,
      decided_by=auth.uid(),decided_at=now() where purchase_order_id=po.id
      and round=po.approval_round and step=active_step.step;
    if p_approve and exists(select 1 from purchase_approval_steps
      where purchase_order_id=po.id and round=po.approval_round and decision is null) then return 'pending_approval'; end if;
  end if;
  if p_approve then
    update purchase_orders set status='approved',approved_by=auth.uid(),approved_at=now() where id=po.id;
    return 'approved';
  end if;
  update purchase_orders set status='cancelled' where id=po.id;
  return 'cancelled';
end $$;

create function public.save_supplier_invoice(p_invoice uuid,p_po uuid,p_number text,p_date date,p_due date,p_tax numeric,p_lines jsonb,p_note text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('purchasing'); po purchase_orders; curr text; subtotal numeric;
begin
  select * into po from purchase_orders where tenant_id=tid and id=p_po and status in ('sent','partial','received') for update;
  if not found then raise exception 'Choose a sent or received purchase order'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'Add at least one invoice line';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_lines) i(po_line_id uuid,quantity integer,unit_cost numeric)
      left join po_lines p on p.tenant_id=tid and p.id=i.po_line_id and p.po_id=po.id
    where p.id is null or i.quantity is null or i.quantity<=0 or i.unit_cost is null or i.unit_cost<0
  ) or (select count(distinct value->>'po_line_id') from jsonb_array_elements(p_lines))<>jsonb_array_length(p_lines) then
    raise exception 'Each invoice line must reference a distinct purchase order line and a positive quantity';
  end if;
  select sum(i.quantity*round(i.unit_cost,4)) into subtotal from jsonb_to_recordset(p_lines) i(quantity integer,unit_cost numeric);
  select coalesce(nullif(upper(settings->>'currency'),''),'USD') into curr from tenants where id=tid;
  insert into supplier_invoices(id,tenant_id,po_id,supplier_id,invoice_number,invoice_date,due_date,currency,lines,subtotal,tax,note,created_by)
  values(p_invoice,tid,po.id,po.supplier_id,trim(p_number),p_date,p_due,curr,p_lines,subtotal,p_tax,nullif(trim(p_note),''),auth.uid())
  on conflict(id) do update set invoice_number=excluded.invoice_number,invoice_date=excluded.invoice_date,
    due_date=excluded.due_date,lines=excluded.lines,subtotal=excluded.subtotal,tax=excluded.tax,note=excluded.note,
    status='pending',differences='[]'
  where supplier_invoices.tenant_id=tid and supplier_invoices.po_id=po.id and supplier_invoices.status in ('pending','exception');
  if not found then raise exception 'Invoice is locked'; end if;
  perform public.match_supplier_invoice(p_invoice,'match');
  return p_invoice;
end $$;

create function public.match_supplier_invoice(p_invoice uuid,p_action text,p_reason text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('purchasing'); invoice supplier_invoices; diff jsonb; exceeds_receipts boolean;
begin
  select * into invoice from supplier_invoices where id=p_invoice and tenant_id=tid;
  if not found then raise exception 'Supplier invoice unavailable'; end if;
  perform 1 from purchase_orders where id=invoice.po_id and tenant_id=tid for update;
  select * into invoice from supplier_invoices where id=p_invoice and tenant_id=tid for update;
  if p_action='export' and invoice.status in ('approved','exported') then
    update supplier_invoices set status='exported' where id=p_invoice returning * into invoice;
    return to_jsonb(invoice);
  end if;
  if p_action='void' and invoice.status in ('pending','exception') then
    update supplier_invoices set status='void' where id=p_invoice returning * into invoice;
    return to_jsonb(invoice);
  end if;
  if coalesce(p_action,'') not in ('match','approve') or invoice.status not in ('pending','exception') then
    raise exception 'Invoice status does not allow this action';
  end if;
  with billed as (
    select l.po_line_id,sum(l.quantity) quantity
    from supplier_invoices i cross join lateral jsonb_to_recordset(i.lines) l(po_line_id uuid,quantity integer)
    where i.tenant_id=tid and i.po_id=invoice.po_id and i.id<>invoice.id and i.status in ('approved','exported') group by l.po_line_id
  ), compared as (
    select p.id as po_line_id, prod.sku, i.quantity, coalesce(p.quantity_received,0)-coalesce(b.quantity,0) as received_available,
      greatest(0,p.quantity_ordered-coalesce(b.quantity,0)) as ordered_available,
      round(i.unit_cost,4) as invoiced_price,p.unit_cost as po_price
    from jsonb_to_recordset(invoice.lines) i(po_line_id uuid,quantity integer,unit_cost numeric)
    join po_lines p on p.id=i.po_line_id and p.tenant_id=tid and p.po_id=invoice.po_id
    join products prod on prod.id=p.product_id and prod.tenant_id=tid
    left join billed b on b.po_line_id=p.id
  )
  select coalesce(jsonb_agg(to_jsonb(c)) filter(where c.quantity>least(c.received_available,c.ordered_available)
    or c.invoiced_price is distinct from c.po_price),'[]'),
    coalesce(bool_or(c.quantity>least(c.received_available,c.ordered_available)),false)
  into diff,exceeds_receipts from compared c;
  if p_action='approve' and (exceeds_receipts or (diff<>'[]' and
    (public.get_user_role() is distinct from 'admin' or nullif(trim(p_reason),'') is null))) then
    p_action:='match';
  end if;
  update supplier_invoices set differences=diff,
    status=case when p_action='approve' then 'approved' when diff='[]' then 'pending' else 'exception' end,
    approved_at=case when p_action='approve' then now() end,
    approved_by=case when p_action='approve' then auth.uid() end,
    approval_reason=case when p_action='approve' and diff<>'[]' then trim(p_reason) end
    where id=p_invoice returning * into invoice;
  return to_jsonb(invoice);
end $$;

revoke all on function public.set_purchase_approval_steps(jsonb),public.capture_purchase_approval_steps(),
  public.enforce_purchase_approval_steps(),public.decide_purchase_order(uuid,boolean),
  public.save_supplier_invoice(uuid,uuid,text,date,date,numeric,jsonb,text),public.match_supplier_invoice(uuid,text,text)
  from public,anon,authenticated;
grant execute on function public.set_purchase_approval_steps(jsonb),public.decide_purchase_order(uuid,boolean),
  public.save_supplier_invoice(uuid,uuid,text,date,date,numeric,jsonb,text),public.match_supplier_invoice(uuid,text,text) to authenticated;
commit;
