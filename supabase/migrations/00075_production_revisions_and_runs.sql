begin;

create table public.manufacturing_bom_revisions (
  id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kit_id uuid not null references public.kits(id),
  revision integer not null check(revision>0),
  label text not null check(length(trim(label)) between 1 and 80),
  components jsonb not null,
  exploded jsonb not null,
  kit_ancestry uuid[] not null,
  released_by uuid not null references public.users(id),
  released_at timestamptz not null default now(),
  unique(kit_id,revision)
);
create index manufacturing_revisions_tenant_idx on public.manufacturing_bom_revisions(tenant_id,kit_id);
create table public.manufacturing_work_centers (
  id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  location_id uuid not null references public.locations(id),
  code text not null check(length(trim(code)) between 1 and 24),
  name text not null check(length(trim(name)) between 1 and 80),
  active boolean not null default true,
  unique(tenant_id,code)
);
alter table public.production_jobs
  add column bom_revision_id uuid references public.manufacturing_bom_revisions(id),
  add column work_center_id uuid references public.manufacturing_work_centers(id),
  add column scheduled_start timestamptz,
  add column scheduled_end timestamptz,
  add column produced_quantity integer not null default 0,
  add column scrapped_quantity integer not null default 0,
  add column rework_quantity integer not null default 0,
  add constraint production_job_planned_output check(produced_quantity>=0 and scrapped_quantity>=0 and rework_quantity>=0
    and produced_quantity+scrapped_quantity+rework_quantity<=quantity);
update public.production_jobs set produced_quantity=quantity where status='completed';
create index production_jobs_center_idx on public.production_jobs(tenant_id,work_center_id,scheduled_start);

create table public.manufacturing_runs (
  id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  job_id uuid not null references public.production_jobs(id),
  good integer not null check(good>=0),
  scrap integer not null check(scrap>=0),
  rework integer not null check(rework>=0),
  material_cost numeric(18,4) not null,
  labor_cost numeric(14,4) not null,
  overhead_cost numeric(14,4) not null,
  output_lot_id uuid references public.lots(id),
  notes text check(length(notes)<=500),
  posted_by uuid not null references public.users(id),
  posted_at timestamptz not null default now(),
  consumption jsonb not null
);
create index manufacturing_run_job_idx on public.manufacturing_runs(tenant_id,job_id);
create table public.manufacturing_rework (
  id uuid primary key references public.manufacturing_runs(id),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  job_id uuid not null references public.production_jobs(id),
  source_lot_id uuid not null references public.lots(id),
  hold_id uuid not null references public.quarantine_holds(id),
  quantity integer not null check(quantity>0),
  repaired integer,
  scrapped integer,
  labor_cost numeric(14,4),
  overhead_cost numeric(14,4),
  resolved_by uuid references public.users(id),
  resolved_at timestamptz,
  output_lot_id uuid references public.lots(id)
);
create index manufacturing_rework_job_idx on public.manufacturing_rework(tenant_id,job_id);
create index manufacturing_rework_hold_idx on public.manufacturing_rework(hold_id) where resolved_at is null;

do $$ declare tbl text; begin
  foreach tbl in array array['manufacturing_bom_revisions','manufacturing_work_centers','manufacturing_runs','manufacturing_rework'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from public,anon,authenticated',tbl);
    execute format('grant select on public.%I to authenticated',tbl);
    execute format('create policy manufacturing_access on public.%I for select to authenticated using
      (tenant_id=(select public.get_tenant_id()) and (select public.suite_has_access(''manufacturing'')))',tbl);
    execute format('create trigger enforce_tenant_relations before insert or update on public.%I
      for each row execute function public.enforce_tenant_relations()',tbl);
  end loop;
end $$;

create function public.release_manufacturing_bom(p_id uuid,p_kit uuid,p_label text,p_components jsonb) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('manufacturing'); output uuid; line record; child manufacturing_bom_revisions;
  component products; lineage uuid[]:=array[p_kit]; exploded jsonb:='[]'; flattened jsonb; rev integer;
begin
  if exists(select 1 from manufacturing_bom_revisions where id=p_id and tenant_id=tid and kit_id=p_kit) then return p_id; end if;
  select k.product_id into output from kits k where k.id=p_kit and k.tenant_id=tid and k.is_active for update;
  if not found then raise exception 'Select an active finished item'; end if;
  if jsonb_typeof(p_components) is distinct from 'array' or jsonb_array_length(p_components) not between 1 and 100 then
    raise exception 'Define between 1 and 100 components';
  end if;
  for line in select x.* from jsonb_to_recordset(p_components) x(product_id uuid,quantity integer,subassembly_revision uuid) loop
    select * into component from products where id=line.product_id and tenant_id=tid and not is_archived and not is_serial_tracked;
    if not found or component.id=output or line.quantity is null or line.quantity not between 1 and 1000000 then
      raise exception 'Choose an active component with a valid quantity';
    end if;
    if line.subassembly_revision is null then
      exploded:=exploded||jsonb_build_array(jsonb_build_object('product_id',component.id,'quantity',line.quantity));
    else
      select b.* into child from manufacturing_bom_revisions b join kits k on k.id=b.kit_id and k.tenant_id=b.tenant_id
        where b.id=line.subassembly_revision and b.tenant_id=tid and k.product_id=component.id;
      if not found or p_kit=any(child.kit_ancestry) then raise exception 'Choose a matching non-circular subassembly revision'; end if;
      if exists(select 1 from jsonb_to_recordset(child.exploded) e(product_id uuid,quantity integer) where e.product_id=output) then
        raise exception 'A subassembly cannot consume the parent finished item';
      end if;
      lineage:=array(select distinct unnest(lineage||child.kit_ancestry));
      exploded:=exploded||coalesce((select jsonb_agg(jsonb_build_object('product_id',e.product_id,
        'quantity',e.quantity::bigint*line.quantity)) from jsonb_to_recordset(child.exploded) e(product_id uuid,quantity integer)),'[]');
      if cardinality(lineage)>100 or jsonb_array_length(exploded)>5000 then raise exception 'Break this bill of materials into smaller assemblies'; end if;
    end if;
  end loop;
  if exists(select 1 from jsonb_to_recordset(exploded) e(product_id uuid,quantity bigint)
    group by e.product_id having sum(e.quantity)>1000000) then raise exception 'Component quantity exceeds one million per unit'; end if;
  select jsonb_agg(jsonb_build_object('product_id',x.product_id,'sku',p.sku,'name',p.name,'quantity',x.quantity) order by p.sku,p.id)
    into flattened from (select e.product_id,sum(e.quantity)::integer quantity from jsonb_to_recordset(exploded) e(product_id uuid,quantity bigint)
      group by e.product_id) x join products p on p.id=x.product_id and p.tenant_id=tid;
  select coalesce(max(revision),0)+1 into rev from manufacturing_bom_revisions where kit_id=p_kit and tenant_id=tid;
  insert into manufacturing_bom_revisions(id,tenant_id,kit_id,revision,label,components,exploded,kit_ancestry,released_by)
    values(p_id,tid,p_kit,rev,trim(p_label),p_components,flattened,lineage,auth.uid());
  return p_id;
end $$;

create function public.save_manufacturing_center(p_id uuid,p_location uuid,p_code text,p_name text,p_active boolean)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('manufacturing');
begin
  if not exists(select 1 from locations where tenant_id=tid and id=p_location and is_active) then raise exception 'Select an active warehouse'; end if;
  insert into manufacturing_work_centers(id,tenant_id,location_id,code,name,active) values(p_id,tid,p_location,upper(trim(p_code)),trim(p_name),p_active)
    on conflict(id) do update set code=excluded.code,name=excluded.name,active=excluded.active
    where manufacturing_work_centers.tenant_id=tid and manufacturing_work_centers.location_id=p_location;
  if not found then raise exception 'Work center location is fixed'; end if;
end $$;

create function public.schedule_manufacturing_job(p_job uuid,p_center uuid,p_start timestamptz,p_end timestamptz) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('manufacturing');
begin
  if p_start is null or p_end is null or p_end<=p_start then raise exception 'Enter a valid schedule'; end if;
  perform 1 from manufacturing_work_centers where id=p_center and tenant_id=tid and active for update;
  if not found then raise exception 'Choose an active work center'; end if;
  if exists(select 1 from production_jobs where tenant_id=tid and work_center_id=p_center and id<>p_job
    and status in ('planned','in_progress') and scheduled_start<p_end and scheduled_end>p_start) then
    raise exception 'This work center is already booked for that time';
  end if;
  update production_jobs set work_center_id=p_center,scheduled_start=p_start,scheduled_end=p_end
    where tenant_id=tid and id=p_job and status='planned';
  if not found then raise exception 'Only a planned work order can be rescheduled'; end if;
end $$;

create function public.plan_revision_work_order(p_id uuid,p_revision uuid,p_quantity integer,p_due date,p_note text,
  p_center uuid,p_start timestamptz,p_end timestamptz)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('manufacturing'); bom manufacturing_bom_revisions;
begin
  if exists(select 1 from production_jobs where id=p_id and tenant_id=tid and bom_revision_id=p_revision) then return p_id; end if;
  select b.* into bom from manufacturing_bom_revisions b join kits k on k.id=b.kit_id and k.tenant_id=b.tenant_id
    join products p on p.id=k.product_id and p.tenant_id=k.tenant_id
    where b.id=p_revision and b.tenant_id=tid and k.is_active and not p.is_archived and not p.is_serial_tracked;
  if not found then raise exception 'Choose a released bill of materials'; end if;
  insert into production_jobs(id,tenant_id,kit_id,quantity,due_date,bom,notes,created_by,bom_revision_id)
    values(p_id,tid,bom.kit_id,p_quantity,p_due,bom.exploded,nullif(trim(p_note),''),auth.uid(),bom.id);
  perform public.schedule_manufacturing_job(p_id,p_center,p_start,p_end);
  return p_id;
end $$;

create function public.post_manufacturing_run(p_id uuid,p_job uuid,p_good integer,p_scrap integer,p_rework integer,
  p_labor numeric,p_overhead numeric,p_note text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('manufacturing'); job production_jobs; component record; lot lots; needed bigint; taken integer;
  used numeric:=0; total_units integer; expiry date; consumed jsonb:='[]'; output_product uuid; center_location uuid;
  good_lot uuid; repair_lot uuid; hold uuid; unit_cost numeric; run manufacturing_runs; bin_row record; remaining integer; local_quantity bigint;
begin
  select * into job from production_jobs where id=p_job and tenant_id=tid for update;
  if not found then raise exception 'Work order unavailable'; end if;
  select * into run from manufacturing_runs where id=p_id and tenant_id=tid and job_id=p_job;
  if found then return to_jsonb(run); end if;
  if job.status is distinct from 'in_progress' or job.bom_revision_id is null then raise exception 'Start a revision work order first'; end if;
  if p_good is null or p_good<0 or p_scrap is null or p_scrap<0 or p_rework is null or p_rework<0
    or p_labor is null or p_labor<0 or p_overhead is null or p_overhead<0 then raise exception 'Enter valid output and costs'; end if;
  total_units:=p_good+p_scrap+p_rework;
  if total_units not between 1 and job.quantity-job.produced_quantity-job.scrapped_quantity-job.rework_quantity then
    raise exception 'Run quantity exceeds the remaining work order quantity';
  end if;
  select location_id into center_location from manufacturing_work_centers where id=job.work_center_id and tenant_id=tid;
  select k.product_id into output_product from kits k join products p on p.id=k.product_id and p.tenant_id=k.tenant_id
    where k.id=job.kit_id and k.tenant_id=tid and not p.is_archived and not p.is_serial_tracked;
  if center_location is null or output_product is null then raise exception 'Work center or output item unavailable'; end if;
  for component in select x.*,p.sku,p.stock_rotation,p.is_archived,p.is_serial_tracked from jsonb_to_recordset(job.bom) x(product_id uuid,quantity integer)
    join products p on p.id=x.product_id and p.tenant_id=tid order by x.product_id
  loop
    if component.is_archived or component.is_serial_tracked then raise exception 'Component % is no longer eligible for production',component.sku; end if;
    needed:=component.quantity::bigint*total_units;
    perform pg_advisory_xact_lock(hashtext(tid::text||component.product_id::text));
    if not exists(select 1 from public.product_shipping_balance(tid,component.product_id,null) b
      where b.on_hand-b.reserved_other>=needed) then raise exception 'Insufficient unreserved component stock'; end if;
    for lot in select l.* from lots l where l.tenant_id=tid and l.product_id=component.product_id and l.status='active'
      and l.quantity_on_hand>0 and (l.expiration_date is null or l.expiration_date>=current_date)
      and not exists(select 1 from quarantine_holds h where h.lot_id=l.id and h.tenant_id=tid and h.status in ('held','rejected'))
      order by case when component.stock_rotation='FEFO' then l.expiration_date end nulls last,
        case when component.stock_rotation='LIFO' then l.received_date end desc nulls last,
        l.received_date,l.id for update
    loop
      exit when needed=0;
      perform 1 from bin_inventory where tenant_id=tid and lot_id=lot.id order by id for update;
      select coalesce(sum(i.quantity) filter(where b.location_id=center_location and b.is_active),0)
        + case when lot.location_id=center_location then greatest(lot.quantity_on_hand-coalesce(sum(i.quantity),0),0) else 0 end
      into local_quantity from bin_inventory i join bins b on b.id=i.bin_id and b.tenant_id=i.tenant_id
      where i.tenant_id=tid and i.lot_id=lot.id and i.product_id=component.product_id
      having coalesce(sum(i.quantity),0)<=lot.quantity_on_hand;
      if coalesce(local_quantity,0)<=0 then continue; end if;
      taken:=least(needed,local_quantity)::integer;
      update lots set quantity_on_hand=quantity_on_hand-taken,status=case when quantity_on_hand=taken then 'depleted'::lot_status else status end where id=lot.id;
      used:=used+taken*coalesce(lot.cost_at_receipt,0);
      if lot.expiration_date is not null then expiry:=least(expiry,lot.expiration_date); end if;
      consumed:=consumed||jsonb_build_array(jsonb_build_object('lot_id',lot.id,'lot_number',lot.lot_number,'product_id',lot.product_id,
        'quantity',taken,'unit_cost',lot.cost_at_receipt));
      insert into stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number,report_location_id)
        values(tid,lot.product_id,lot.id,auth.uid(),-taken,'adjust','Production component issue',p_id::text,center_location);
      remaining:=taken;
      for bin_row in select i.id,i.quantity from bin_inventory i join bins b on b.id=i.bin_id and b.tenant_id=i.tenant_id
        where i.tenant_id=tid and i.lot_id=lot.id and i.product_id=component.product_id and i.quantity>0
          and b.location_id=center_location and b.is_active order by i.id for update of i loop
        exit when remaining=0;
        update bin_inventory set quantity=quantity-least(remaining,bin_row.quantity) where id=bin_row.id;
        remaining:=remaining-least(remaining,bin_row.quantity);
      end loop;
      needed:=needed-taken;
    end loop;
    if needed>0 then raise exception 'Insufficient % stock at the work center warehouse. Transfer stock before posting.',component.sku; end if;
  end loop;
  unit_cost:=(used+round(p_labor,4)+round(p_overhead,4))/nullif(p_good+p_rework,0);
  if p_good>0 then
    insert into lots(tenant_id,product_id,lot_number,quantity_on_hand,location_id,cost_at_receipt,expiration_date)
      values(tid,output_product,'MFG-'||p_id::text,p_good,center_location,unit_cost,expiry) returning id into good_lot;
    insert into stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number)
      values(tid,output_product,good_lot,auth.uid(),p_good,'adjust','Production output',p_id::text);
  end if;
  insert into manufacturing_runs(id,tenant_id,job_id,good,scrap,rework,material_cost,labor_cost,overhead_cost,output_lot_id,notes,posted_by,consumption)
    values(p_id,tid,p_job,p_good,p_scrap,p_rework,used,p_labor,p_overhead,good_lot,nullif(trim(p_note),''),auth.uid(),consumed) returning * into run;
  if p_rework>0 then
    insert into lots(tenant_id,product_id,lot_number,quantity_on_hand,location_id,cost_at_receipt,expiration_date)
      values(tid,output_product,'REWORK-'||p_id::text,p_rework,center_location,unit_cost,expiry) returning id into repair_lot;
    insert into quarantine_holds(tenant_id,lot_id,product_id,quantity,reason,held_by)
      values(tid,repair_lot,output_product,p_rework,'Manufacturing rework',auth.uid()) returning id into hold;
    insert into manufacturing_rework(id,tenant_id,job_id,source_lot_id,hold_id,quantity) values(p_id,tid,p_job,repair_lot,hold,p_rework);
    insert into stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number)
      values(tid,output_product,repair_lot,auth.uid(),p_rework,'adjust','Production output held for rework',p_id::text);
  end if;
  update production_jobs set produced_quantity=produced_quantity+p_good,scrapped_quantity=scrapped_quantity+p_scrap,
    rework_quantity=rework_quantity+p_rework,material_cost=coalesce(material_cost,0)+used,
    labor_cost=coalesce(labor_cost,0)+p_labor,overhead_cost=coalesce(overhead_cost,0)+p_overhead,
    output_lot_id=coalesce(good_lot,output_lot_id),
    status=case when produced_quantity+p_good+scrapped_quantity+p_scrap=quantity and rework_quantity+p_rework=0 then 'completed' else status end,
    completed_at=case when produced_quantity+p_good+scrapped_quantity+p_scrap=quantity and rework_quantity+p_rework=0 then now() end
    where id=p_job;
  return to_jsonb(run);
end $$;

create function public.prevent_unreviewed_rework_release() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if old.status='held' and new.status is distinct from old.status and exists (
    select 1 from manufacturing_rework r where r.tenant_id=old.tenant_id and r.hold_id=old.id and r.resolved_at is null
  ) then raise exception 'Resolve this hold from the Manufacturing work order'; end if;
  return new;
end $$;
create trigger prevent_unreviewed_rework_release before update on public.quarantine_holds
 for each row execute function public.prevent_unreviewed_rework_release();

create function public.resolve_manufacturing_rework(p_id uuid,p_good integer,p_scrap integer,p_labor numeric,p_overhead numeric)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access('manufacturing'); repair manufacturing_rework; original lots; new_lot uuid;
begin
  select * into repair from manufacturing_rework where tenant_id=tid and id=p_id;
  if not found then raise exception 'Rework unavailable'; end if;
  perform 1 from production_jobs where id=repair.job_id and tenant_id=tid and status in ('in_progress','completed') for update;
  if not found then raise exception 'Work order unavailable'; end if;
  select * into repair from manufacturing_rework where tenant_id=tid and id=p_id for update;
  if repair.resolved_at is not null then return to_jsonb(repair); end if;
  if p_good is null or p_good<0 or p_scrap is null or p_scrap<0 or p_good+p_scrap<>repair.quantity
    or p_labor is null or p_labor<0 or p_overhead is null or p_overhead<0 then raise exception 'Account for every rework unit and enter valid costs'; end if;
  select * into original from lots where tenant_id=tid and id=repair.source_lot_id for update;
  if original.quantity_on_hand is distinct from repair.quantity then raise exception 'Rework lot quantity changed'; end if;
  if p_good>0 then
    insert into lots(tenant_id,product_id,lot_number,quantity_on_hand,location_id,cost_at_receipt,expiration_date,status)
      values(tid,original.product_id,'REPAIRED-'||p_id::text,p_good,original.location_id,
        (original.cost_at_receipt*repair.quantity+round(p_labor,4)+round(p_overhead,4))/p_good,original.expiration_date,
        case when original.expiration_date<current_date then 'expired'::lot_status else 'active'::lot_status end)
        returning id into new_lot;
    insert into stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number)
      values(tid,original.product_id,new_lot,auth.uid(),p_good,'adjust','Repaired production output',p_id::text);
  end if;
  update manufacturing_rework set repaired=p_good,scrapped=p_scrap,labor_cost=p_labor,overhead_cost=p_overhead,
    resolved_at=now(),resolved_by=auth.uid(),output_lot_id=new_lot where id=p_id returning * into repair;
  update quarantine_holds set status=case when p_good=0 then 'destroyed'::quarantine_status else 'released'::quarantine_status end where id=repair.hold_id;
  update lots set quantity_on_hand=0,status='depleted' where id=repair.source_lot_id;
  update bin_inventory set quantity=0 where tenant_id=tid and lot_id=repair.source_lot_id and quantity<>0;
  insert into stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number)
    values(tid,original.product_id,original.id,auth.uid(),-repair.quantity,'adjust','Rework lot resolved',p_id::text);
  update production_jobs set produced_quantity=produced_quantity+p_good,scrapped_quantity=scrapped_quantity+p_scrap,
    rework_quantity=rework_quantity-repair.quantity,labor_cost=coalesce(labor_cost,0)+p_labor,
    overhead_cost=coalesce(overhead_cost,0)+p_overhead,output_lot_id=coalesce(new_lot,output_lot_id),
    status=case when produced_quantity+scrapped_quantity+repair.quantity=quantity and rework_quantity=repair.quantity then 'completed' else status end,
    completed_at=case when produced_quantity+scrapped_quantity+repair.quantity=quantity and rework_quantity=repair.quantity then now() end
    where id=repair.job_id;
  return to_jsonb(repair);
end $$;

create or replace function public.production_material_plan()
returns table(product_id uuid,sku text,name text,required bigint,available bigint,shortage bigint,first_due date)
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare tid uuid := public.require_suite_access('manufacturing');
begin
  return query
    with demand as (
      select m.product_id,min(m.sku) sku,min(m.name) name,sum(m.quantity::bigint*greatest(j.quantity-j.produced_quantity-j.scrapped_quantity-j.rework_quantity,0)) required,min(j.due_date) first_due
      from production_jobs j cross join lateral jsonb_to_recordset(j.bom) m(product_id uuid,sku text,name text,quantity integer)
      where j.tenant_id=tid and j.status in ('planned','in_progress') group by m.product_id
    )
    select d.product_id,d.sku,d.name,d.required::bigint,stock.available,
      greatest(d.required-stock.available,0)::bigint,d.first_due
    from demand d cross join lateral (
      select greatest(b.on_hand-b.reserved_other,0) available from public.product_shipping_balance(tid,d.product_id,null) b
    ) stock
    order by shortage desc,d.first_due,d.sku;
end $$;

create or replace function public.update_production_job(p_id uuid,p_action text,p_labor numeric default 0,p_overhead numeric default 0)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid := public.require_suite_access('manufacturing'); job production_jobs; posted jsonb; component record;
  kit kits; materials numeric; outputlot uuid; output_assembly uuid;
begin
  select * into job from production_jobs where id=p_id and tenant_id=tid for update;
  if not found then raise exception 'Production job not found'; end if;
  if p_action='start' and job.status='planned' then
    update production_jobs set status='in_progress',started_at=now() where id=job.id returning * into job;
  elsif p_action='cancel' and job.status in ('planned','in_progress') then
    if job.rework_quantity>0 then raise exception 'Resolve open rework before cancelling this job'; end if;
    update production_jobs set status='cancelled' where id=job.id returning * into job;
  elsif p_action='complete' and job.status='in_progress' then
    if job.bom_revision_id is not null then raise exception 'Post a production run to complete this job'; end if;
    if p_labor is null or p_labor<0 or p_overhead is null or p_overhead<0 then
      raise exception 'Costs must be zero or greater';
    end if;
    select * into kit from kits where id=job.kit_id and tenant_id=tid and is_active for update;
    if not found then raise exception 'This bill of materials is no longer active'; end if;
    perform 1 from kit_components where tenant_id=tid and kit_id=kit.id order by component_product_id,id for update;
    if (select jsonb_agg(jsonb_build_array(m.product_id,m.quantity) order by m.product_id,m.quantity)
      from jsonb_to_recordset(job.bom) m(product_id uuid,quantity integer)) is distinct from
      (select jsonb_agg(jsonb_build_array(c.component_product_id,c.quantity) order by c.component_product_id,c.quantity)
      from kit_components c where c.tenant_id=tid and c.kit_id=kit.id) then
      raise exception 'The bill of materials changed. Cancel this job and create a new one with the current components';
    end if;
    if not exists(select 1 from products where id=kit.product_id and tenant_id=tid and not is_archived) then
      raise exception 'The output product is archived';
    end if;
    for component in select m.product_id,sum(m.quantity::bigint*job.quantity) quantity
      from jsonb_to_recordset(job.bom) m(product_id uuid,quantity integer) group by m.product_id order by m.product_id loop
      perform pg_advisory_xact_lock(hashtext(tid::text||component.product_id::text));
      if not exists(select 1 from public.product_shipping_balance(tid,component.product_id,null) b
        where b.on_hand-b.reserved_other>=component.quantity) then
        raise exception 'Insufficient available components. Review the material plan';
      end if;
    end loop;
    posted:=public.assemble_kit(gen_random_uuid(),kit.id,job.quantity,format('Production job WO-%s',job.job_number));
    outputlot:=(posted->>'lot_id')::uuid;
    output_assembly:=(posted->>'assembly_id')::uuid;
    select coalesce(sum(c.quantity_used*l.cost_at_receipt),0) into materials
      from kit_assembly_lots c join lots l on l.id=c.lot_id and l.tenant_id=c.tenant_id
      where c.tenant_id=tid and c.assembly_id=output_assembly;
    update lots set cost_at_receipt=(materials+round(p_labor,4)+round(p_overhead,4))/job.quantity
      where tenant_id=tid and id=outputlot;
    update production_jobs set status='completed',completed_at=now(),produced_quantity=quantity,assembly_id=output_assembly,output_lot_id=outputlot,
      material_cost=materials,labor_cost=p_labor,overhead_cost=p_overhead where id=job.id returning * into job;
  elsif not ((p_action='complete' and job.status='completed') or (p_action='start' and job.status='in_progress')
    or (p_action='cancel' and job.status='cancelled')) then raise exception 'Invalid production job transition';
  end if;
  return to_jsonb(job);
end $$;

revoke all on function public.release_manufacturing_bom(uuid,uuid,text,jsonb),
  public.save_manufacturing_center(uuid,uuid,text,text,boolean),public.schedule_manufacturing_job(uuid,uuid,timestamptz,timestamptz),
  public.plan_revision_work_order(uuid,uuid,integer,date,text,uuid,timestamptz,timestamptz),
  public.post_manufacturing_run(uuid,uuid,integer,integer,integer,numeric,numeric,text),public.prevent_unreviewed_rework_release(),
  public.resolve_manufacturing_rework(uuid,integer,integer,numeric,numeric) from public,anon,authenticated;
grant execute on function public.release_manufacturing_bom(uuid,uuid,text,jsonb),
  public.save_manufacturing_center(uuid,uuid,text,text,boolean),public.schedule_manufacturing_job(uuid,uuid,timestamptz,timestamptz),
  public.plan_revision_work_order(uuid,uuid,integer,date,text,uuid,timestamptz,timestamptz),
  public.post_manufacturing_run(uuid,uuid,integer,integer,integer,numeric,numeric,text),
  public.resolve_manufacturing_rework(uuid,integer,integer,numeric,numeric) to authenticated;
commit;
