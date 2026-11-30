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
  original_subject text := current_setting('request.jwt.claim.sub',true);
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
  history_lot uuid;
  selling_site uuid;
  partial_line record;
  report_id uuid := public.demo_fixture_id(p_tenant,'reports-sample-movements');
  report_options jsonb := '{"metrics":["received","shipped","net","movements"],"group_by":"sku"}';
  center_id uuid := public.demo_fixture_id(p_tenant,'reports-work-center');
  revision_id uuid := public.demo_fixture_id(p_tenant,'reports-work-bom');
  history_job uuid := public.demo_fixture_id(p_tenant,'report-job-history');
  sample_invoice uuid := public.demo_fixture_id(p_tenant,'sample-invoice-partial');
  invoice_to_pay uuid;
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
  perform set_config('request.jwt.claim.sub',actor::text,true);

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
      history_lot := public.demo_fixture_id(p_tenant,'report-channel-lot:'||sample.number);
      insert into public.lots(id,tenant_id,product_id,lot_number,quantity_on_hand,received_date,cost_at_receipt,location_id,status,notes)
        values(history_lot,p_tenant,product_row.id,'HBR-SAMPLE-CHANNEL-LOT-'||sample.number,0,placed::date-5,product_row.cost,main_location,'depleted','Sample shipped lot');
      insert into public.shipment_lines(tenant_id,shipment_id,product_id,lot_id,quantity,created_at)
        values(p_tenant,shipment_id,product_row.id,history_lot,sample.units,shipped);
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
      history_lot := public.demo_fixture_id(p_tenant,'report-counter-lot:'||sample.number);
      select r.location_id into selling_site from public.pos_registers r
        where r.tenant_id=p_tenant and r.id=coalesce(counter_ids[sample.counter],counter_ids[1]);
      insert into public.lots(id,tenant_id,product_id,lot_number,quantity_on_hand,received_date,cost_at_receipt,location_id,status,notes)
        values(history_lot,p_tenant,product_row.id,'HBR-SAMPLE-POS-LOT-'||sample.number,0,placed::date-5,product_row.cost,selling_site,'depleted','Sample counter sale lot');
      insert into public.shipment_lines(tenant_id,shipment_id,product_id,lot_id,quantity,created_at)
        values(p_tenant,shipment_id,product_row.id,history_lot,sample.units,placed);
      insert into public.pos_sales(tenant_id,request_id,order_id,items,total,tax,tendered,change,created_by,created_at,shift_id,payment_method)
        values(p_tenant,public.demo_fixture_id(p_tenant,'report-counter-sale:'||sample.number),order_id,
          jsonb_build_array(jsonb_build_object('productId',product_row.id,'sku',product_row.sku,'label',product_row.name,
            'lineType','product','quantity',sample.units,'unitPrice',product_row.price,'discount',0)),
          amount,0,greatest(amount,sample.tender),greatest(sample.tender-amount,0),actor,placed,shift_id,sample.method);
    end loop;
  end if;

  insert into public.purchase_approval_templates(tenant_id,step,label,approver_role,minimum_amount)
    select p_tenant,v.step,v.label,v.role,v.minimum from (values
      (1,'Buyer review','manager',0),(2,'Budget approval','admin',2000)
    ) v(step,label,role,minimum) where not exists (
      select 1 from public.purchase_approval_templates t where t.tenant_id=p_tenant
    );
  select p.id po_id,l.id line_id,l.quantity_ordered,l.unit_cost into partial_line
    from public.purchase_orders p join public.po_lines l on l.tenant_id=p_tenant and l.po_id=p.id
    where p.tenant_id=p_tenant and p.po_number='HBR-DEMO-PO-PARTIAL' and p.status='partial' order by l.id limit 1;
  if partial_line.line_id is not null and not exists(select 1 from public.supplier_invoices i where i.id=sample_invoice) then
    perform public.save_supplier_invoice(sample_invoice,partial_line.po_id,'HBR-SAMPLE-INV-031',
      current_date-2,current_date+28,0,jsonb_build_array(jsonb_build_object('po_line_id',partial_line.line_id,
        'quantity',partial_line.quantity_ordered,'unit_cost',partial_line.unit_cost)),
      'Sample invoice includes the remainder of a partial receipt');
  end if;

  insert into public.analytics_reports(id,tenant_id,user_id,name,metrics,group_by,lookback,cadence,email)
    values(report_id,p_tenant,actor,'Sample Stock Activity by SKU',array['received','shipped','net','movements'],'sku',30,'off',false)
    on conflict do nothing;
  insert into public.analytics_report_runs(report_id,tenant_id,user_id,run_date,data)
    select r.id,p_tenant,actor,current_date,public.build_analytics_report(p_tenant,report_options,current_date-30,current_date-1)
      from public.analytics_reports r where r.id=report_id and r.tenant_id=p_tenant and r.user_id=actor
    on conflict do nothing;

  insert into public.commerce_account_terms(tenant_id,customer_id,net_days)
    values(p_tenant,buyer,30) on conflict(customer_id) do nothing;
  order_id := public.demo_fixture_id(p_tenant,'report-channel-order:2');
  if exists(select 1 from public.sales_orders o where o.id=order_id and o.tenant_id=p_tenant and o.status='shipped') then
    invoice_to_pay := public.issue_commerce_invoice(order_id);
    if not exists(select 1 from public.commerce_invoice_payments p where p.invoice_id=invoice_to_pay and p.tenant_id=p_tenant) then
      perform public.record_commerce_invoice_payment(public.demo_fixture_id(p_tenant,'reports-demo-invoice-payment'),
        invoice_to_pay,10,'Sample deposit recorded from an offline payment');
    end if;
  end if;
  insert into public.commerce_return_requests(id,tenant_id,customer_id,order_id,product_id,quantity,reason,created_at)
    select public.demo_fixture_id(p_tenant,'reports-demo-buyer-return'),p_tenant,o.customer_id,o.id,l.product_id,1,
      'Sample buyer ordered the wrong size',now()-interval '2 days'
    from public.sales_orders o join public.sales_order_lines l on l.order_id=o.id and l.tenant_id=p_tenant
    where o.id=public.demo_fixture_id(p_tenant,'report-channel-order:3') and o.tenant_id=p_tenant and o.status='shipped'
    on conflict(id) do nothing;

  select j.kit_id,j.bom into kit_id,kit_bom from public.production_jobs j
    join public.kits k on k.id=j.kit_id and k.tenant_id=p_tenant and k.is_active
    where j.tenant_id=p_tenant and j.status='completed' and j.notes like 'Sample %' and j.bom_revision_id is null
    order by j.created_at,j.id limit 1;
  if kit_id is not null and main_location is not null then
    if not exists(select 1 from public.manufacturing_work_centers w where w.id=center_id) then
      perform public.save_manufacturing_center(center_id,main_location,'HBR-DEMO-PACK','Sample Assembly Bench',true);
    end if;
    if not exists(select 1 from public.manufacturing_bom_revisions b where b.id=revision_id) then
      perform public.release_manufacturing_bom(revision_id,kit_id,'Sample Starter Kit Revision',kit_bom);
    end if;
    perform public.plan_revision_work_order(public.demo_fixture_id(p_tenant,'reports-revision-work-order'),
      revision_id,12,current_date+1,'Sample run ready to start',center_id,now()+interval '6 hours',now()+interval '8 hours');
    insert into public.production_jobs(id,tenant_id,kit_id,quantity,due_date,status,bom,notes,created_by,
      created_at,started_at,completed_at,material_cost,labor_cost,overhead_cost,produced_quantity,
      bom_revision_id,work_center_id,scheduled_start,scheduled_end)
    values
      (public.demo_fixture_id(p_tenant,'report-job-replenish'),p_tenant,kit_id,240,current_date+12,'planned',kit_bom,
        'Sample seasonal run with a projected material shortage',actor,now()-interval '1 day',null,null,null,null,null,
        0,null,null,null,null),
      (history_job,p_tenant,kit_id,16,current_date-15,'completed',kit_bom,
        'Sample historical production for cost comparison',actor,now()-interval '19 days',now()-interval '17 days',
        now()-interval '14 days',108.80,35,8,16,revision_id,center_id,now()-interval '17 days',now()-interval '14 days')
    on conflict(id) do nothing;
    insert into public.manufacturing_runs(id,tenant_id,job_id,good,scrap,rework,material_cost,labor_cost,overhead_cost,notes,posted_by,posted_at,consumption)
      values(public.demo_fixture_id(p_tenant,'reports-history-run'),p_tenant,history_job,16,0,0,108.80,35,8,
        'Sample historical shift production',actor,now()-interval '14 days',
        (select jsonb_agg(jsonb_build_object('quantity',16*c.quantity,'lot_number','Sample '||c.sku) order by c.sku)
          from jsonb_to_recordset(kit_bom) c(quantity integer,sku text)))
      on conflict(id) do nothing;
  end if;

  insert into public.freight_proof_of_delivery(load_id,tenant_id,signed_by,delivered_at,carrier_reference,recorded_by)
    select l.id,p_tenant,'Sample Receiving Desk',l.delivered_at,l.tracking_reference,actor
    from public.freight_loads l where l.tenant_id=p_tenant and l.status='delivered' and l.delivered_at is not null
      and nullif(l.tracking_reference,'') is not null and l.tracking_reference like 'HBR-DEMO-%'
    on conflict(load_id) do nothing;
  if main_location is not null then
    insert into public.freight_loads(id,tenant_id,location_id,destination,carrier,equipment,planned_pickup,estimated_cost,status,created_by)
      values(public.demo_fixture_id(p_tenant,'report-late-pickup'),p_tenant,main_location,'Sample Harbor Wholesale Dock',
        'Sample City Cartage','ltl',now()-interval '3 hours',128.25,'planned',actor)
      on conflict(id) do nothing;
  end if;
  perform set_config('request.jwt.claim.sub',coalesce(original_subject,''),true);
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

create or replace function public.purge_expired_demo_workspaces(p_limit integer default 30) returns integer
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  expired record;
  removed integer := 0;
begin
  for expired in
    select d.tenant_id,d.user_id from public.demo_workspaces d
      join public.tenants t on t.id=d.tenant_id
      where d.expires_at<=now() and t.slug='public-demo-'||d.user_id::text
        and t.settings->'is_demo'='true'::jsonb
      order by d.expires_at
      limit least(greatest(coalesce(p_limit,30),1),120)
      for update of d skip locked
  loop
    perform set_config('invexiqs.purging_demo_tenant',expired.tenant_id::text,true);
    delete from public.pos_sale_returns where tenant_id=expired.tenant_id;
    delete from public.pos_sales where tenant_id=expired.tenant_id;
    delete from public.transfer_stock where tenant_id=expired.tenant_id;
    delete from public.tenants where id=expired.tenant_id and slug='public-demo-'||expired.user_id::text;
    delete from auth.users where id=expired.user_id and raw_app_meta_data ? 'invexiqs_demo_until';
    removed := removed+1;
  end loop;
  perform set_config('invexiqs.purging_demo_tenant','',true);
  return removed;
end
$$;

select invexiqs_internal.seed_suite_report_demo(t.id) from public.tenants t
where (t.slug='harborline-packaging-test' and exists(select 1 from public.users u where u.tenant_id=t.id
    and u.is_active and u.role='manager' and lower(u.email)='harborline-manager@example.test'))
  or exists(select 1 from public.demo_workspaces d join public.users u on u.id=d.user_id and u.tenant_id=d.tenant_id and u.is_active
    where d.tenant_id=t.id and d.expires_at>now());

commit;
