begin;

create schema invexiqs_internal;
revoke all on schema invexiqs_internal from public,anon,authenticated;
grant usage on schema invexiqs_internal to service_role;

-- Add synthetic history only to the named test workspace and to server-provisioned
-- demo sessions. Deterministic keys make this safe to retry without resetting work.
create function invexiqs_internal.seed_suite_report_demo(p_tenant uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid;
  buyer uuid;
  alternate_buyer uuid;
  carton products;
  tape products;
  kit_id uuid;
  kit_bom jsonb;
  main_location uuid;
  counter_ids uuid[];
  import_connection uuid := public.demo_fixture_id(p_tenant,'reports-example-imports');
  sample record;
  order_id uuid;
  shipment_id uuid;
  shift_id uuid;
  product_row products;
  placed timestamptz;
  shipped timestamptz;
  ref text;
  amount numeric;
begin
  select u.id into actor from public.users u join public.tenants t on t.id=u.tenant_id
    where u.tenant_id=p_tenant and u.is_active and (
      (t.slug='harborline-packaging-test' and lower(u.email)='harborline-manager@example.test' and u.role='manager')
      or exists(select 1 from public.demo_workspaces d where d.tenant_id=t.id and d.user_id=u.id and d.expires_at>now())
    );
  if actor is null then raise exception 'A current Harborline demo workspace is required' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtext('suite-report-demo:'||p_tenant::text));

  select p.* into carton from public.products p where p.tenant_id=p_tenant and p.sku='HBR-DEMO-KRAFT' and not p.is_archived;
  select p.* into tape from public.products p where p.tenant_id=p_tenant and p.sku='HBR-DEMO-TAPE' and not p.is_archived;
  select c.id into buyer from public.customers c where c.tenant_id=p_tenant and not c.is_archived
    and c.name like '%(Sample)%' order by c.name,c.id limit 1;
  select c.id into alternate_buyer from public.customers c where c.tenant_id=p_tenant and not c.is_archived
    and c.name like '%(Sample)%' and c.id<>buyer order by c.name,c.id limit 1;
  select w.id into main_location from public.locations w where w.tenant_id=p_tenant and w.is_active
    and w.name like 'Harborline Distribution%' order by w.id limit 1;
  if carton.id is null or tape.id is null or buyer is null then return; end if;

  -- Use the existing sample stock receipt timestamps in the supplier scorecard.
  insert into public.inventory_operations(tenant_id,request_id,operation,result,created_at)
  select p_tenant,public.demo_fixture_id(p_tenant,'report-po-timing:'||p.id::text),'receive-po',
    jsonb_build_object('po_id',p.id,'sample',true),movement.completed_at
  from public.purchase_orders p
  join lateral (
    select max(m.created_at) completed_at from public.stock_movements m
    where m.tenant_id=p_tenant and m.movement_type='receive' and m.reference_number=p.po_number
  ) movement on movement.completed_at is not null
  where p.tenant_id=p_tenant and p.status='received' and p.po_number ~ '^HBR-DEMO-PO-WEEK-[0-9]+$'
    and not exists(select 1 from public.inventory_operations o where o.tenant_id=p_tenant
      and o.operation='receive-po' and o.result->>'po_id'=p.id::text)
  on conflict (tenant_id,request_id) do nothing;

  insert into public.woocommerce_connections(id,tenant_id,name,encrypted_secret,enabled)
    values(import_connection,p_tenant,'Harborline Sample Channels','disabled-demo-row',false)
    on conflict (id) do nothing;

  -- Sample orders model multiple channels without enabling any store credential.
  for sample in select * from (values
    (1,'WEB',2,18,'confirmed','Sample Parcel',null,0::numeric),
    (2,'WEB',5,36,'shipped','Sample Parcel','delivered',12.50),
    (3,'WEB',16,24,'shipped','Sample City Cartage','delivered',8.20),
    (4,'SHOPIFY',4,12,'shipped','Sample Quay Parcel','in_transit',9.30),
    (5,'SHOPIFY',8,20,'shipped','Sample Quay Parcel','available_for_pickup',7.85),
    (6,'WOO',1,10,'confirmed','Sample Parcel',null,0),
    (7,'WOO',12,15,'shipped','Sample City Cartage','delivered',10.65),
    (8,'WEB',28,48,'shipped','Sample Parcel','delivered',14.25),
    (9,'WEB',45,32,'shipped','Sample Parcel','delivered',11.35)
  ) as v(number,channel,age,units,status,carrier,delivery,label_cost) loop
    order_id := public.demo_fixture_id(p_tenant,'report-channel-order:'||sample.number);
    shipment_id := public.demo_fixture_id(p_tenant,'report-channel-shipment:'||sample.number);
    placed := now()-make_interval(days=>sample.age);
    shipped := case when sample.status='shipped' then placed+interval '20 hours' end;
    ref := sample.channel||'-HBR-SAMPLE-'||sample.number;
    product_row := case when sample.number%2=0 then carton else tape end;
    insert into public.sales_orders(id,tenant_id,customer_id,order_number,status,created_by,notes,created_at,updated_at,
      ship_date,tracking_number,carrier,shipping_rate,delivery_status,tracking_updated_at)
    values(order_id,p_tenant,case when sample.number%3=0 then coalesce(alternate_buyer,buyer) else buyer end,
      ref,sample.status::order_status,actor,'Sample channel order',placed,coalesce(shipped,placed),shipped::date,
      case when shipped is not null then 'HBR-SAMPLE-PARCEL-'||sample.number end,
      case when shipped is not null then sample.carrier end,nullif(sample.label_cost,0),sample.delivery,
      case when shipped is not null then least(shipped+interval '2 days',now()) end)
    on conflict (id) do nothing;
    if not found then continue; end if;

    insert into public.sales_order_lines(tenant_id,order_id,product_id,quantity_ordered,quantity_shipped,unit_price,created_at)
      values(p_tenant,order_id,product_row.id,sample.units,case when shipped is not null then sample.units else 0 end,product_row.price,placed);
    if shipped is not null then
      insert into public.shipments(id,tenant_id,order_id,customer_id,shipped_by,shipped_at,tracking_number,notes,created_at)
        select shipment_id,p_tenant,o.id,o.customer_id,actor,shipped,o.tracking_number,'Sample channel shipment',shipped
        from public.sales_orders o where o.id=order_id;
      insert into public.shipment_lines(tenant_id,shipment_id,product_id,quantity,created_at)
        values(p_tenant,shipment_id,product_row.id,sample.units,shipped);
    end if;
    if sample.channel='WOO' then
      insert into public.woocommerce_imports(tenant_id,connection_id,external_id,order_id,payload,updated_at)
        values(p_tenant,import_connection,43000+sample.number,order_id,jsonb_build_object('id',43000+sample.number,'sample',true),placed)
        on conflict (connection_id,external_id) do nothing;
    end if;
  end loop;

  insert into public.woocommerce_imports(tenant_id,connection_id,external_id,error,payload,updated_at)
    values(p_tenant,import_connection,43010,'Sample import needs SKU mapping: HBR-SAMPLE-UNKNOWN',
      jsonb_build_object('id',43010,'sample',true),now()-interval '4 hours')
    on conflict (connection_id,external_id) do nothing;

  select array_agg(r.id order by r.name,r.id) into counter_ids from public.pos_registers r where r.tenant_id=p_tenant and r.is_active;
  if coalesce(cardinality(counter_ids),0)>0 then
    for sample in select * from (values
      (1,1,2,4,'cash',20,0.00),(2,2,6,3,'cash',40,-0.75),(3,1,9,8,'card',0,0.00),
      (4,2,13,7,'cash',20,0.50),(5,1,18,5,'card',0,0.00),(6,2,35,9,'cash',40,0.00)
    ) as v(number,counter,age,units,method,tender,variance) loop
      shift_id := public.demo_fixture_id(p_tenant,'report-shift:'||sample.number);
      order_id := public.demo_fixture_id(p_tenant,'report-counter-order:'||sample.number);
      shipment_id := public.demo_fixture_id(p_tenant,'report-counter-shipment:'||sample.number);
      placed := now()-make_interval(days=>sample.age);
      product_row := case when sample.method='cash' then carton else tape end;
      amount := round(product_row.price*sample.units,2);
      ref := 'POS-HBR-SAMPLE-'||sample.number;
      insert into public.pos_register_shifts(id,tenant_id,register_id,opened_by,opened_at,opening_cash,closed_by,closed_at,
        expected_cash,counted_cash,variance,notes)
      select shift_id,p_tenant,coalesce(counter_ids[sample.counter],counter_ids[1]),actor,placed-interval '2 hours',100,actor,
        placed+interval '3 hours',c.cash,c.cash+sample.variance,sample.variance,'Sample historical register closeout'
      from (select 100+case when sample.method='cash' then amount else 0 end cash) c
      on conflict(id) do nothing;
      if not found then continue; end if;
      insert into public.sales_orders(id,tenant_id,order_number,customer_id,status,ship_date,notes,created_by,created_at,updated_at)
        values(order_id,p_tenant,ref,buyer,'shipped',placed::date,'Sample counter sale',actor,placed,placed);
      insert into public.sales_order_lines(tenant_id,order_id,product_id,quantity_ordered,quantity_shipped,unit_price,created_at)
        values(p_tenant,order_id,product_row.id,sample.units,sample.units,product_row.price,placed);
      insert into public.shipments(id,tenant_id,order_id,customer_id,shipped_by,shipped_at,notes,created_at)
        values(shipment_id,p_tenant,order_id,buyer,actor,placed,'Sample counter pickup',placed);
      insert into public.shipment_lines(tenant_id,shipment_id,product_id,quantity,created_at)
        values(p_tenant,shipment_id,product_row.id,sample.units,placed);
      insert into public.pos_sales(tenant_id,request_id,order_id,items,total,tax,tendered,change,created_by,created_at,shift_id,payment_method)
        values(p_tenant,public.demo_fixture_id(p_tenant,'report-counter-sale:'||sample.number),order_id,
          jsonb_build_array(jsonb_build_object('productId',product_row.id,'sku',product_row.sku,'label',product_row.name,
            'lineType','product','quantity',sample.units,'unitPrice',product_row.price,'discount',0)),
          amount,0,greatest(amount,sample.tender),greatest(sample.tender-amount,0),actor,placed,shift_id,sample.method);
    end loop;
  end if;

  select j.kit_id,j.bom into kit_id,kit_bom from public.production_jobs j
    join public.kits k on k.id=j.kit_id and k.tenant_id=p_tenant and k.is_active
    where j.tenant_id=p_tenant and j.status='completed' and j.notes like 'Sample %'
    order by j.created_at,j.id limit 1;
  if kit_id is not null then
    insert into public.production_jobs(id,tenant_id,kit_id,quantity,due_date,status,bom,notes,created_by,
      created_at,started_at,completed_at,material_cost,labor_cost,overhead_cost)
    values
      (public.demo_fixture_id(p_tenant,'report-job-replenish'),p_tenant,kit_id,240,current_date+12,'planned',kit_bom,
        'Sample seasonal run with a projected material shortage',actor,now()-interval '1 day',null,null,null,null,null),
      (public.demo_fixture_id(p_tenant,'report-job-history'),p_tenant,kit_id,16,current_date-15,'completed',kit_bom,
        'Sample historical production for cost comparison',actor,now()-interval '19 days',now()-interval '17 days',
        now()-interval '14 days',108.80,35,8)
    on conflict(id) do nothing;
  end if;
  if main_location is not null then
    insert into public.freight_loads(id,tenant_id,location_id,destination,carrier,equipment,planned_pickup,estimated_cost,status,created_by)
      values(public.demo_fixture_id(p_tenant,'report-late-pickup'),p_tenant,main_location,'Sample Harbor Wholesale Dock',
        'Sample City Cartage','ltl',now()-interval '3 hours',128.25,'planned',actor)
      on conflict(id) do nothing;
  end if;
end $$;

create function public.create_demo_workspace_with_reports(p_user_id uuid) returns uuid
language plpgsql security invoker set search_path=public,pg_temp as $$
declare tid uuid := public.create_demo_workspace(p_user_id);
begin
  perform invexiqs_internal.seed_suite_report_demo(tid);
  return tid;
end $$;

revoke all on function invexiqs_internal.seed_suite_report_demo(uuid),public.create_demo_workspace_with_reports(uuid) from public,anon,authenticated;
grant execute on function invexiqs_internal.seed_suite_report_demo(uuid),
  public.create_demo_workspace_with_reports(uuid) to service_role;

select invexiqs_internal.seed_suite_report_demo(t.id) from public.tenants t
where (t.slug='harborline-packaging-test' and exists(select 1 from public.users u where u.tenant_id=t.id
    and u.is_active and u.role='manager' and lower(u.email)='harborline-manager@example.test'))
  or exists(select 1 from public.demo_workspaces d join public.users u on u.id=d.user_id and u.tenant_id=d.tenant_id and u.is_active
    where d.tenant_id=t.id and d.expires_at>now());

commit;
