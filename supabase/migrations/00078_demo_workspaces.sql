begin;

create table public.demo_workspaces (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  expires_at timestamptz not null
);
create index demo_workspaces_expiry on public.demo_workspaces(expires_at);
alter table public.demo_workspaces enable row level security;
revoke all on public.demo_workspaces from public, anon, authenticated;

-- Demo access expires independently of the browser's refresh token.
create or replace function public.get_tenant_id() returns uuid
language sql security definer stable set search_path=public,pg_temp as $$
  select u.tenant_id from public.users u
  where u.id=auth.uid() and u.is_active
    and not exists (select 1 from public.demo_workspaces d where d.user_id=u.id and d.expires_at<=now())
$$;

create or replace function public.get_user_role() returns public.user_role
language sql security definer stable set search_path=public,pg_temp as $$
  select case when u.access_level='scanner_only' then 'staff'::public.user_role else u.role end
  from public.users u where u.id=auth.uid() and u.tenant_id=public.get_tenant_id()
$$;

create function public.is_demo_visitor() returns boolean
language sql security definer stable set search_path=public,pg_temp as $$
  select exists (select 1 from public.demo_workspaces d where d.user_id=auth.uid())
$$;
revoke all on function public.is_demo_visitor() from public, anon, authenticated;
grant execute on function public.is_demo_visitor() to authenticated;

-- A demo administrator can change sample settings, but cannot attach real identities
-- or upload personal files to a short-lived workspace.
create policy demo_user_insert_guard on public.users as restrictive for insert to authenticated
  with check (not public.is_demo_visitor());
create policy demo_user_delete_guard on public.users as restrictive for delete to authenticated
  using (not public.is_demo_visitor());
do $storage$
begin
  if to_regclass('storage.objects') is not null then
    execute $policy$create policy demo_storage_insert_guard on storage.objects as restrictive for insert to authenticated
      with check (not public.is_demo_visitor())$policy$;
    execute $policy$create policy demo_storage_update_guard on storage.objects as restrictive for update to authenticated
      with check (not public.is_demo_visitor())$policy$;
  end if;
end
$storage$;

create function public.demo_fixture_id(workspace uuid, label text) returns uuid
language sql immutable set search_path=public,pg_temp as $$
  select overlay(overlay(md5(workspace::text || ':' || label) placing '8' from 13 for 1) placing '8' from 17 for 1)::uuid
$$;

-- Only the service role can initialize a server-created, confirmed demo identity.
-- All fixtures are synthesized locally for this workspace.
create function public.create_demo_workspace(p_user_id uuid) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $demo$
declare
  company uuid := gen_random_uuid();
  manager uuid := p_user_id;
  identity_email text;
  trial_end timestamptz;
  existing_tenant uuid;
  original_subject text := current_setting('request.jwt.claim.sub', true);
  today date := current_date;
  dc uuid := public.demo_fixture_id(company,'dc');
  sample_store uuid := public.demo_fixture_id(company,'commerce-import');
  ready_load uuid := public.demo_fixture_id(company,'freight-ready');
  annex uuid := public.demo_fixture_id(company,'annex');
  zone_pick uuid := public.demo_fixture_id(company,'zone-pick');
  zone_bulk uuid := public.demo_fixture_id(company,'zone-bulk');
  zone_annex uuid := public.demo_fixture_id(company,'zone-annex');
  bin_pick uuid := public.demo_fixture_id(company,'bin-pick');
  bin_bulk uuid := public.demo_fixture_id(company,'bin-bulk');
  bin_stage uuid := public.demo_fixture_id(company,'bin-stage');
  bin_hold uuid := public.demo_fixture_id(company,'bin-hold');
  bin_annex uuid := public.demo_fixture_id(company,'bin-annex');
  bin_annex_pick uuid := public.demo_fixture_id(company,'bin-annex-pick');
  carton uuid := public.demo_fixture_id(company,'product-carton');
  labels uuid := public.demo_fixture_id(company,'product-labels');
  tape uuid := public.demo_fixture_id(company,'product-tape');
  adhesive uuid := public.demo_fixture_id(company,'product-adhesive');
  kit_product uuid := public.demo_fixture_id(company,'product-kit');
  scanner uuid := public.demo_fixture_id(company,'product-scanner');
  seasonal uuid := public.demo_fixture_id(company,'product-seasonal');
  carton_lot uuid := public.demo_fixture_id(company,'lot-carton');
  label_lot uuid := public.demo_fixture_id(company,'lot-labels');
  tape_lot uuid := public.demo_fixture_id(company,'lot-tape');
  tape_annex_lot uuid := public.demo_fixture_id(company,'lot-tape-annex');
  adhesive_lot uuid := public.demo_fixture_id(company,'lot-adhesive');
  held_lot uuid := public.demo_fixture_id(company,'lot-held');
  expired_lot uuid := public.demo_fixture_id(company,'lot-expired');
  recall_lot uuid := public.demo_fixture_id(company,'lot-recall');
  scanner_lot uuid := public.demo_fixture_id(company,'lot-scanner');
  buyer uuid := public.demo_fixture_id(company,'buyer-market');
  buyer_bulk uuid := public.demo_fixture_id(company,'buyer-bulk');
  vendor uuid := public.demo_fixture_id(company,'vendor-kraft');
  vendor_labels uuid := public.demo_fixture_id(company,'vendor-labels');
  vendor_adhesive uuid := public.demo_fixture_id(company,'vendor-equip');
  wholesale uuid := public.demo_fixture_id(company,'pricing-wholesale');
  volume uuid := public.demo_fixture_id(company,'pricing-volume');
  kit uuid := public.demo_fixture_id(company,'kit');
  po_late uuid := public.demo_fixture_id(company,'po-late');
  po_late_line uuid := public.demo_fixture_id(company,'po-late-line');
  po_waiting uuid := public.demo_fixture_id(company,'po-waiting-approval');
  po_partial uuid := public.demo_fixture_id(company,'po-partial');
  po_partial_line uuid := public.demo_fixture_id(company,'po-partial-line');
  order_wave uuid := public.demo_fixture_id(company,'order-wave');
  order_wave_two uuid := public.demo_fixture_id(company,'order-wave-2');
  order_aging uuid := public.demo_fixture_id(company,'order-aging');
  order_exception uuid := public.demo_fixture_id(company,'order-exception');
  order_serial uuid := public.demo_fixture_id(company,'order-serial');
  shipment_exception uuid := public.demo_fixture_id(company,'shipment-exception');
  shipment_serial uuid := public.demo_fixture_id(company,'shipment-serial');
  carton_exception uuid := public.demo_fixture_id(company,'carton-exception');
  transfer_completed uuid := public.demo_fixture_id(company,'transfer-completed');
  transfer_line uuid := public.demo_fixture_id(company,'transfer-line');
  transfer_pending uuid := public.demo_fixture_id(company,'transfer-pending');
  plan_id uuid := public.demo_fixture_id(company,'count-plan');
  count_due uuid := public.demo_fixture_id(company,'count-due');
  count_review uuid := public.demo_fixture_id(company,'count-review');
  count_done uuid := public.demo_fixture_id(company,'count-done');
  task_putaway uuid := public.demo_fixture_id(company,'task-putaway-open');
  kit_completed uuid := public.demo_fixture_id(company,'job-complete');
  ship_delivered uuid := public.demo_fixture_id(company,'load-delivered');
  ship_planned uuid := public.demo_fixture_id(company,'load-planned');
  sample_register uuid := public.demo_fixture_id(company,'desk-register');
  closed_shift uuid;
  open_shift uuid;
  customer_return uuid := public.demo_fixture_id(company,'return-customer');
  supplier_return uuid := public.demo_fixture_id(company,'return-supplier');
  notice uuid := public.demo_fixture_id(company,'notice');
  linked_confirmation uuid := public.demo_fixture_id(company,'supplier-confirmation');
  followup uuid;
  item record;
  n int;
  shipped_on date;
  history_po uuid;
  history_order uuid;
  history_shipment uuid;
  history_lot uuid;
  carton_units int;
  label_units int;
begin
  select a.email, (a.raw_app_meta_data->>'invexiqs_demo_until')::timestamptz
  into identity_email, trial_end
  from auth.users a where a.id=manager and a.email_confirmed_at is not null
    and a.email ~ '^demo-[0-9a-f]{32}@public-demo[.]wms[.]local$';
  if identity_email is null or trial_end is null or trial_end<=now()
      or trial_end>now()+interval '2 hours 1 minute' then
    raise exception 'Expected a server-provisioned demo identity' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('invexiqs.create_demo_workspace'));
  select d.tenant_id into existing_tenant from public.demo_workspaces d where d.user_id=manager;
  if found then return existing_tenant; end if;
  if exists (select 1 from public.users u where u.id=manager) then
    raise exception 'A workspace identity already exists' using errcode='42501';
  end if;
  if (select count(*) from public.demo_workspaces) >= 120 then
    raise exception 'Demo capacity reached' using errcode='53300';
  end if;

  insert into public.tenants(id,name,slug,settings) values
    (company,'Harborline Packaging Supply (Demo)','public-demo-'||manager::text,
      '{"is_demo":true,"onboarding_completed":true,"preset":"full","currency":"USD","enabled_modules":{"kitting":true,"dscsa_tracking":true,"customer_portal":true,"temperature_monitoring":true}}');
  insert into public.users(id,tenant_id,email,full_name,role,access_level,is_active) values
    (manager,company,identity_email,'Demo Owner','admin','full',true);
  insert into public.demo_workspaces(tenant_id,user_id,expires_at) values(company,manager,trial_end);
  insert into public.tenant_billing(tenant_id,plan,status,trial_ends_at)
    values(company,'enterprise','trialing',trial_end);
  perform set_config('request.jwt.claim.sub',manager::text,true);

  insert into public.locations(id,tenant_id,name,code,address) values
    (dc,company,'Harborline Distribution Center','HDC','110 Example Dock Road, Sample Harbor, NY 00000');
  insert into public.locations(id,tenant_id,name,code,address) values
    (annex,company,'South Quay Overflow (Sample)','HBR-ANNEX','220 Example Quay, Sample Harbor, NY 00000');
  insert into public.zones(id,tenant_id,location_id,name,code,storage_requirement,temperature_min,temperature_max,notes) values
    (zone_pick,company,dc,'Demo Pick Face','HBR-PICK','room_temp',15,27,'Sample fast-moving pick face'),
    (zone_bulk,company,dc,'Demo Bulk and Quality','HBR-BULK','room_temp',15,25,'Sample reserve, staging, and quality bins'),
    (zone_annex,company,annex,'Sample Overflow','HBR-OVR','room_temp',15,27,'Sample secondary warehouse stock');
  insert into public.bins(id,tenant_id,location_id,zone_id,bin_code,bin_type,description,max_weight,max_volume) values
    (bin_pick,company,dc,zone_pick,'HBR-P01','primary','Sample active pick face',1200,80),
    (bin_bulk,company,dc,zone_bulk,'HBR-B01','bulk','Sample reserve stock',2800,200),
    (bin_stage,company,dc,zone_bulk,'HBR-STG','staging','Sample inbound staging',2300,140),
    (bin_hold,company,dc,zone_bulk,'HBR-Q01','returns','Sample quality hold area',900,65),
    (bin_annex,company,annex,zone_annex,'HBR-O01','bulk','Sample overflow reserve',2500,180),
    (bin_annex_pick,company,annex,zone_annex,'HBR-O02','primary','Sample overflow pick face',1200,85);

  insert into public.suppliers(id,tenant_id,name,contact_name,email,phone,address,account_number,notes) values
    (vendor,company,'Harbor Paper & Board (Sample)','Morgan Reed','kraft-supplier@example.test','+1 202-555-0120','10 Example Boardwalk, Sample Harbor, NY 00000','HBR-DEMO-SUP-1','Sample replenishment supplier'),
    (vendor_labels,company,'Blue Quay Label Co. (Sample)','Avery Patel',identity_email,'+1 202-555-0121','20 Example Boardwalk, Sample Harbor, NY 00000','HBR-DEMO-SUP-2','Sample label stock supplier'),
    (vendor_adhesive,company,'Clearwater Packaging Supply (Sample)','Jordan Lee','equipment-supplier@example.test','+1 202-555-0122','30 Example Boardwalk, Sample Harbor, NY 00000','HBR-DEMO-SUP-3','Sample adhesive and equipment supplier');
  insert into public.price_tiers(id,tenant_id,name,description,discount_percent) values
    (wholesale,company,'Sample Wholesale','Standard Harborline test wholesale terms',8),
    (volume,company,'Sample Volume Buyer','Test distributor tier for larger orders',14);
  insert into public.customers(id,tenant_id,name,contact_name,email,phone,ship_to_address,price_tier_id,notes) values
    (buyer,company,'Seabreeze Market (Sample)','Riley Chen','seabreeze-buyer@example.test','+1 202-555-0130','100 Example Market Way, Sample Harbor, NY 00000',wholesale,'Sample retail customer'),
    (buyer_bulk,company,'Juniper Fulfillment (Sample)','Taylor Brooks','juniper-buyer@example.test','+1 202-555-0131','200 Example Fulfillment Way, Sample Harbor, NY 00000',volume,'Sample volume customer');
  insert into public.portal_memberships(auth_user_id,tenant_id,customer_id) values (manager,company,buyer);
  insert into public.supplier_portal_memberships(auth_user_id,tenant_id,supplier_id) values (manager,company,vendor_labels);

  insert into public.products(id,tenant_id,sku,name,category,manufacturer,supplier_id,unit_of_measure,cost,price,
    low_stock_threshold,reorder_point,reorder_quantity,par_level_min,par_level_max,lead_time_days,
    is_lot_tracked,is_serial_tracked,expiry_alert_days,stock_rotation,cycle_count_class,cycle_count_class_locked,notes) values
    (carton,company,'HBR-DEMO-KRAFT','Kraft Mailer Carton (Sample)','Cartons','Harbor Paper & Board',vendor,'each',1.15,2.05,75,90,200,80,300,7,false,false,0,'FIFO','A',true,'Sample fast-moving carton'),
    (labels,company,'HBR-DEMO-LABEL','4 × 6 Thermal Label Roll (Sample)','Labels','Blue Quay Label Co.',vendor_labels,'roll',5.25,11.80,60,70,120,60,240,9,true,false,0,'FIFO','A',false,'Sample reorder and putaway item'),
    (tape,company,'HBR-DEMO-TAPE','Reinforced Paper Tape (Sample)','Packing supplies','Harbor Paper & Board',vendor,'roll',4.50,8.50,18,32,70,24,160,6,false,false,0,'LIFO','B',false,'Sample warehouse transfer stock'),
    (adhesive,company,'HBR-DEMO-ADH','Carton Adhesive Concentrate (Sample)','Adhesives','Clearwater Packaging Supply',vendor_adhesive,'each',9.20,17.90,12,20,50,15,100,12,true,false,30,'FEFO','B',false,'Sample expiry, quarantine, and traceability item'),
    (kit_product,company,'HBR-DEMO-KIT','Small Parcel Starter Kit (Sample)','Kits','Harborline',vendor,'each',7.65,15.50,12,18,45,12,85,5,true,false,0,'FIFO','B',false,'Sample manufactured pack'),
    (scanner,company,'HBR-DEMO-SCAN','Handheld Label Scanner (Sample)','Equipment','Clearwater Packaging Supply',vendor_adhesive,'each',84,139,2,3,6,2,15,14,true,true,0,'FIFO','C',false,'Sample serial-tracked equipment'),
    (seasonal,company,'HBR-DEMO-SEASON','Holiday Gift Mailer (Sample)','Cartons','Harbor Paper & Board',vendor,'each',1.80,3.50,25,35,120,30,180,14,true,false,0,'FIFO','D',false,'Sample out-of-stock seasonal item');
  insert into public.product_uom_conversions(tenant_id,product_id,uom_name,conversion_factor,barcode,is_default,is_orderable,is_sellable,weight)
    values (company,carton,'each',1,'810006780101',true,true,true,0.40),
    (company,carton,'case',25,'810006780118',false,true,true,10),
    (company,labels,'case',10,'810006780125',false,true,true,6.8),
    (company,tape,'case',12,'810006780132',false,true,true,11.4);
  insert into public.product_parts(tenant_id,product_id,part_number,total_parts,part_description,part_sku,notes)
    values (company,scanner,1,2,'Sample scanner body','HBR-DEMO-SCAN-BODY','Assembly example'),
    (company,scanner,2,2,'Sample USB charging dock','HBR-DEMO-SCAN-DOCK','Assembly example');
  insert into public.customer_prices(tenant_id,customer_id,product_id,custom_price,effective_date,expiration_date,notes) values
    (company,buyer,carton,1.75,today-30,today+95,'Sample customer-specific carton price'),
    (company,buyer_bulk,labels,9.90,today-25,today+120,'Sample volume label price');
  insert into public.promotions(tenant_id,product_id,name,sale_price,original_price,start_date,end_date,status,notes,created_by) values
    (company,labels,'Sample Shipping Label Special',10.40,11.80,now()-interval '5 days',now()+interval '15 days','active','Sample promotion for display',manager),
    (company,kit_product,'Sample Parcel Kit Launch',13.95,15.50,now()+interval '4 days',now()+interval '25 days','scheduled','Sample upcoming promotion',manager);

  insert into public.product_bin_assignments(tenant_id,product_id,bin_id,bin_role,min_quantity,max_quantity,reorder_point,unit_of_measure) values
    (company,carton,bin_pick,'primary',60,95,50,'each'),
    (company,carton,bin_bulk,'secondary',40,280,45,'each'),
    (company,labels,bin_pick,'primary',16,40,12,'roll'),
    (company,labels,bin_stage,'secondary',0,80,0,'roll'),
    (company,tape,bin_bulk,'secondary',18,150,24,'roll'),
    (company,tape,bin_annex,'secondary',8,100,12,'roll'),
    (company,adhesive,bin_annex_pick,'primary',8,35,8,'each');

  for item in select * from (values
    (carton_lot,carton,vendor,dc,zone_bulk,bin_bulk,'HBR-DEMO-CARTON-A',160,160,1.15::numeric,10,null::int,'active'),
    (public.demo_fixture_id(company,'lot-carton-wave'),carton,vendor,dc,zone_bulk,bin_bulk,'HBR-DEMO-CARTON-WAVE',64,64,1.15,2,null,'active'),
    (label_lot,labels,vendor_labels,dc,zone_bulk,bin_stage,'HBR-DEMO-LABEL-A',38,38,5.25,4,null,'active'),
    (tape_lot,tape,vendor,dc,zone_bulk,bin_bulk,'HBR-DEMO-TAPE-A',105,117,4.50,12,null,'active'),
    (tape_annex_lot,tape,vendor,annex,zone_annex,bin_annex,'HBR-DEMO-TAPE-B',31,19,4.50,8,null,'active'),
    (adhesive_lot,adhesive,vendor_adhesive,annex,zone_annex,bin_annex_pick,'HBR-DEMO-ADH-A',20,20,9.20,31,8,'active'),
    (held_lot,adhesive,vendor_adhesive,dc,zone_bulk,bin_hold,'HBR-DEMO-ADH-HOLD',8,8,9.20,5,82,'active'),
    (expired_lot,adhesive,vendor_adhesive,dc,zone_bulk,bin_hold,'HBR-DEMO-ADH-EXPIRED',6,6,9.20,110,-4,'expired'),
    (recall_lot,adhesive,vendor_adhesive,dc,zone_bulk,bin_hold,'HBR-DEMO-ADH-TRACE',3,12,9.20,26,65,'recalled'),
    (scanner_lot,scanner,vendor_adhesive,dc,zone_bulk,bin_bulk,'HBR-DEMO-SCAN-A',4,5,84,20,null,'active')
  ) as samples(lot_id,product_id,supplier_id,location_id,zone_id,bin_id,lot_number,on_hand,received,unit_cost,age,expiry,status)
  loop
    insert into public.lots(id,tenant_id,product_id,lot_number,expiration_date,quantity_on_hand,received_date,
      supplier_id,cost_at_receipt,location,location_id,zone_id,status,notes,created_at,updated_at)
      select item.lot_id,company,item.product_id,item.lot_number,today+item.expiry,item.on_hand,today-item.age,
        item.supplier_id,item.unit_cost,b.bin_code,item.location_id,item.zone_id,item.status::public.lot_status,
        'Harborline sample lot',today-item.age,today-item.age
      from public.bins b where b.id=item.bin_id and b.tenant_id=company;
    insert into public.bin_inventory(tenant_id,bin_id,product_id,lot_id,quantity)
      values(company,item.bin_id,item.product_id,item.lot_id,item.on_hand - case when item.lot_id=carton_lot then 40 else 0 end);
    insert into public.stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number,created_at)
      values(company,item.product_id,item.lot_id,manager,item.received,'receive','Sample warehouse receipt',item.lot_number,today-item.age);
  end loop;
  insert into public.bin_inventory(tenant_id,bin_id,product_id,lot_id,quantity) values(company,bin_pick,carton,carton_lot,40);
  insert into public.stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number,created_at) values
    (company,tape,tape_lot,manager,-12,'adjust','Sample transfer to South Quay','HBR-DEMO-TRANSFER-RECEIVED',today-7),
    (company,tape,tape_annex_lot,manager,12,'adjust','Sample transfer receipt at South Quay','HBR-DEMO-TRANSFER-RECEIVED',today-6),
    (company,adhesive,recall_lot,manager,-9,'ship','Sample recall trace shipment','HBR-DEMO-SO-EXCEPTION',today-12),
    (company,adhesive,recall_lot,manager,0,'recall','Sample recall exercise','HBR-DEMO-RECALL',today-2),
    (company,scanner,scanner_lot,manager,-1,'ship','Sample serialized shipment','HBR-DEMO-SO-SERIAL',today-9);

  for n in 0..7 loop
    shipped_on := today - 3 - n*7;
    carton_units := 60 + (7-n)*8;
    label_units := 22 + (7-n)*4;
    history_po := public.demo_fixture_id(company,'history-po-' || n);
    history_order := public.demo_fixture_id(company,'history-order-' || n);
    history_shipment := public.demo_fixture_id(company,'history-shipment-' || n);
    insert into public.purchase_orders(id,tenant_id,po_number,supplier_id,status,order_date,expected_date,location_id,
      approved_by,approved_at,notes,total_amount,created_by,created_at,updated_at) values
      (history_po,company,'HBR-DEMO-PO-WEEK-' || (n+1),case when n%2=0 then vendor else vendor_labels end,
       'received',shipped_on-9,shipped_on-6,dc,manager,shipped_on-9,'Sample weekly purchase history',
       carton_units*1.15+label_units*5.25,manager,shipped_on-9,shipped_on-6+case when n%3=0 then 2 else 0 end);
    insert into public.sales_orders(id,tenant_id,order_number,customer_id,status,ship_date,notes,created_by,created_at,updated_at,
      tracking_number,carrier,delivery_status,tracking_updated_at) values
      (history_order,company,'HBR-DEMO-SO-WEEK-' || (n+1),case when n%2=0 then buyer else buyer_bulk end,'shipped',
       shipped_on,'Sample weekly fulfillment history',manager,shipped_on-2,shipped_on,
       'HBR-DEMO-PARCEL-' || (n+1),'Sample Parcel','delivered',shipped_on+1);
    insert into public.shipments(id,tenant_id,order_id,customer_id,shipped_by,shipped_at,tracking_number,notes,created_at) values
      (history_shipment,company,history_order,case when n%2=0 then buyer else buyer_bulk end,manager,
       shipped_on,'HBR-DEMO-PARCEL-' || (n+1),'Sample weekly shipment',shipped_on);
    for item in select * from (values
      (carton,carton_units,1.15::numeric,2.05::numeric,'CARTON'),(labels,label_units,5.25::numeric,11.80::numeric,'LABEL')
    ) as history(product_id,units,cost,price,short_name) loop
      history_lot := public.demo_fixture_id(company,'history-lot-' || item.short_name || '-' || n);
      insert into public.lots(id,tenant_id,product_id,lot_number,quantity_on_hand,received_date,supplier_id,
        cost_at_receipt,location,location_id,zone_id,status,notes,created_at,updated_at) values
        (history_lot,company,item.product_id,'HBR-DEMO-HISTORY-' || item.short_name || '-' || (n+1),0,
         shipped_on-4,case when n%2=0 then vendor else vendor_labels end,item.cost,'HBR-B01',dc,zone_bulk,
         'depleted','Sample fully shipped lot',shipped_on-4,shipped_on);
      insert into public.po_lines(tenant_id,po_id,product_id,quantity_ordered,quantity_received,unit_cost,created_at) values
        (company,history_po,item.product_id,item.units,item.units,item.cost,shipped_on-9);
      insert into public.sales_order_lines(tenant_id,order_id,product_id,quantity_ordered,quantity_shipped,unit_price,created_at) values
        (company,history_order,item.product_id,item.units,item.units,item.price,shipped_on-2);
      insert into public.shipment_lines(tenant_id,shipment_id,product_id,lot_id,quantity,created_at) values
        (company,history_shipment,item.product_id,history_lot,item.units,shipped_on);
      insert into public.stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number,created_at) values
        (company,item.product_id,history_lot,manager,item.units,'receive','Sample weekly receipt','HBR-DEMO-PO-WEEK-' || (n+1),shipped_on-4),
        (company,item.product_id,history_lot,manager,-item.units,'ship','Sample weekly shipment','HBR-DEMO-SO-WEEK-' || (n+1),shipped_on);
    end loop;
  end loop;

  insert into public.purchase_orders(id,tenant_id,po_number,supplier_id,status,order_date,expected_date,location_id,total_amount,
    notes,created_by,approved_by,approved_at,created_at,updated_at) values
    (po_late,company,'HBR-DEMO-PO-LATE',vendor_labels,'sent',today-13,today-3,dc,630,
      'Sample overdue supplier replenishment',manager,manager,today-12,today-13,today-12),
    (po_waiting,company,'HBR-DEMO-PO-APPROVAL',vendor,'pending_approval',today-1,today+7,dc,4830,
      'Sample bulk purchase awaiting administrator approval',manager,null,null,today-1,today-1),
    (po_partial,company,'HBR-DEMO-PO-PARTIAL',vendor_labels,'partial',today-9,today-2,dc,315,
      'Sample delivery with usable and damaged cases',manager,manager,today-8,today-9,today-4);
  insert into public.po_lines(id,tenant_id,po_id,product_id,quantity_ordered,quantity_received,unit_cost,notes) values
    (po_late_line,company,po_late,labels,120,0,5.25,'Sample expected label replenishment'),
    (public.demo_fixture_id(company,'po-waiting-line'),company,po_waiting,carton,4200,0,1.15,'Sample bulk carton restock'),
    (po_partial_line,company,po_partial,labels,60,38,5.25,'Sample accepted 38 rolls and held four damaged rolls');
  insert into public.suite_subscriptions (tenant_id,product,status,stripe_price_id,current_period_end)
    select company, addon, 'trialing', 'invexiqs_demo_access', trial_end
    from unnest(array['purchasing','analytics','commerce','pos','shipping','manufacturing']) as addon;
  insert into public.purchase_approval_rules(tenant_id,admin_threshold,separate_approver) values(company,3500,true);
  insert into public.po_receiving_discrepancies(tenant_id,po_id,po_line_id,request_id,recorded_by,ordered_quantity,
    previously_received,usable_quantity,damaged_quantity,remaining_quantity,confirmed_shortage,lot_number,note,created_at) values
    (company,po_partial,po_partial_line,public.demo_fixture_id(company,'receiving-request'),manager,60,0,38,4,22,false,
     'HBR-DEMO-LABEL-A','Sample receiving discrepancy. Four rolls were damaged and the balance is due.',today-4);
  insert into public.inbound_notices(id,tenant_id,po_id,reference,expected_date,tracking,created_at) values
    (notice,company,po_late,'HBR-DEMO-ASN-042',today+1,'HBR-DEMO-INBOUND-042',today-1);
  insert into public.inbound_notice_lines(tenant_id,notice_id,po_line_id,expected_quantity,delivered_quantity)
    values(company,notice,po_late_line,120,0);

  insert into public.sales_orders(id,tenant_id,order_number,customer_id,status,ship_date,notes,created_by,created_at,updated_at,
    tracking_number,carrier,delivery_status,tracking_updated_at) values
    (order_wave,company,'HBR-DEMO-SO-WAVE',buyer,'confirmed',null,'Sample order for scanner picking',manager,today-1,today-1,null,null,null,null),
    (order_wave_two,company,'HBR-DEMO-SO-WAVE-2',buyer_bulk,'confirmed',null,'Sample order in the shared picking wave',manager,today-1,today-1,null,null,null,null),
    (order_aging,company,'HBR-DEMO-SO-AGING',buyer_bulk,'confirmed',null,'Sample order waiting more than two days',manager,today-5,today-5,null,null,null,null),
    (order_exception,company,'HBR-DEMO-SO-EXCEPTION',buyer,'shipped',today-12,'Sample carrier return and lot trace',manager,
      today-14,today-12,'HBR-DEMO-PARCEL-R71','Sample Parcel','return_to_sender',today-1),
    (order_serial,company,'HBR-DEMO-SO-SERIAL',buyer_bulk,'shipped',today-9,'Sample serialized equipment shipment',manager,
      today-11,today-9,'HBR-DEMO-PARCEL-S21','Sample Parcel','delivered',today-8);
  insert into public.sales_order_lines(tenant_id,order_id,product_id,quantity_ordered,quantity_shipped,unit_price) values
    (company,order_wave,carton,9,0,1.75),(company,order_wave,tape,3,0,8.50),
    (company,order_wave_two,tape,5,0,7.62),
    (company,order_aging,labels,8,0,9.90),
    (company,order_exception,adhesive,9,9,17.90),(company,order_serial,scanner,1,1,139);
  insert into public.shipments(id,tenant_id,order_id,customer_id,shipped_by,shipped_at,tracking_number,notes,created_at) values
    (shipment_exception,company,order_exception,buyer,manager,today-12,'HBR-DEMO-PARCEL-R71','Sample return-to-sender shipment',today-12),
    (shipment_serial,company,order_serial,buyer_bulk,manager,today-9,'HBR-DEMO-PARCEL-S21','Sample shipment with serial trace',today-9);
  insert into public.serial_numbers(id,tenant_id,lot_id,product_id,serial_number,is_shipped,shipped_at,shipment_id,notes,created_at)
    select public.demo_fixture_id(company,'scanner-serial-' || g),company,scanner_lot,scanner,'HBR-DEMO-SCAN-SN-' || lpad(g::text,3,'0'),
     g=1,case when g=1 then today-9 end,case when g=1 then shipment_serial end,'Sample scanner serial',today-20
     from generate_series(1,5) g;
  insert into public.shipment_lines(tenant_id,shipment_id,product_id,lot_id,serial_number_id,quantity,created_at) values
    (company,shipment_exception,adhesive,recall_lot,null,9,today-12),
    (company,shipment_serial,scanner,scanner_lot,public.demo_fixture_id(company,'scanner-serial-1'),1,today-9);
  insert into public.shipment_cartons(id,tenant_id,shipment_id,carton_number,tracking_number,contents,delivery_status,tracking_updated_at,pallet_code)
    values (carton_exception,company,shipment_exception,'HBR-DEMO-CTN-R71','HBR-DEMO-CTN-TRACK-R71',
      jsonb_build_array(jsonb_build_object('product_id',adhesive,'sku','HBR-DEMO-ADH','quantity',9)),
      'return_to_sender',today-1,'HBR-DEMO-PALLET-Q1');

  insert into public.transfers(id,tenant_id,transfer_number,from_location_id,to_location_id,status,initiated_by,received_by,
    shipped_at,received_at,notes,created_at,updated_at) values
    (transfer_completed,company,'HBR-DEMO-TRANSFER-RECEIVED',dc,annex,'received',manager,manager,
      today-7,today-6,'Sample 12-roll transfer to South Quay',today-8,today-6),
    (transfer_pending,company,'HBR-DEMO-TRANSFER-PENDING',annex,dc,'pending',manager,null,
      null,null,'Sample draft transfer for the next route',today-1,today-1);
  insert into public.transfer_lines(id,tenant_id,transfer_id,product_id,lot_id,quantity,quantity_received) values
    (transfer_line,company,transfer_completed,tape,tape_lot,12,12),
    (public.demo_fixture_id(company,'transfer-pending-line'),company,transfer_pending,tape,tape_annex_lot,8,0);
  insert into public.transfer_stock(transfer_line_id,tenant_id,source_lot_id,quantity_dispatched,quantity_received,snapshot)
    select transfer_line,company,tape_lot,12,12,to_jsonb(l) from public.lots l where l.tenant_id=company and l.id=tape_lot;
  insert into public.dock_appointments(tenant_id,date,time_slot,dock_door,type,carrier_name,reference,notes,status) values
    (company,today,'08:00','Door 1','inbound','Sample Harbor Freight','HBR-DEMO-PO-LATE','Sample expected label arrival','scheduled'),
    (company,today,'10:30','Door 2','outbound','Sample Quay Parcel','HBR-DEMO-SO-WAVE','Sample outbound pick wave','arrived'),
    (company,today,'14:00','Door 3','inbound','Sample City Cartage','HBR-DEMO-PO-PARTIAL','Sample unloading example','in_progress'),
    (company,today-1,'13:00','Door 2','outbound','Sample Quay Parcel','HBR-DEMO-FREIGHT-CLOSED','Sample completed pickup','completed'),
    (company,today+1,'09:00','Door 4','inbound','Sample Harbor Freight','HBR-DEMO-ASN-042','Sample reserved dock appointment','scheduled');

  insert into public.quarantine_holds(tenant_id,lot_id,product_id,status,reason,quantity,held_by,held_at,notes) values
    (company,held_lot,adhesive,'held','Sample damaged inner seals',8,manager,today-4,'Sample quality review awaiting disposition'),
    (company,recall_lot,adhesive,'held','Sample lot trace exercise',3,manager,today-2,'Sample stock isolated after a traceability exercise');
  insert into public.returns(id,tenant_id,return_number,return_type,status,customer_id,supplier_id,reason,disposition,
    credit_amount,inspected_by,inspected_at,notes,created_by,created_at) values
    (customer_return,company,'HBR-DEMO-RT-CUSTOMER','customer_return','inspecting',buyer,null,'Sample carrier return',null,
      null,manager,today-1,'Sample return pending inspection',manager,today-2),
    (supplier_return,company,'HBR-DEMO-RT-SUPPLIER','supplier_rma','pending',null,vendor_adhesive,'Sample damaged seals','return_to_supplier',
      73.60,null,null,'Sample supplier return awaiting approval',manager,today-3);
  insert into public.return_lines(tenant_id,return_id,product_id,lot_id,quantity,disposition,reason) values
    (company,customer_return,adhesive,recall_lot,3,'quarantine','Sample inspection hold'),
    (company,supplier_return,adhesive,held_lot,8,'return_to_supplier','Sample supplier return request');
  insert into public.temperature_logs(tenant_id,zone_id,temperature,is_excursion,recorded_by,recorded_at,notes) values
    (company,zone_bulk,22.1,false,manager,now()-interval '2 hours','Sample bulk check'),
    (company,zone_bulk,27.6,true,manager,now()-interval '1 day','Sample temperature excursion at staging'),
    (company,zone_annex,21.4,false,manager,now()-interval '4 hours','Sample annex check');
  insert into public.documents(tenant_id,doc_type,title,file_name,entity_type,entity_id,expiration_date,notes,uploaded_by,created_at) values
    (company,'sds','Sample adhesive safety data sheet','harborline-demo-sds.pdf','product',adhesive,today+24,'Sample metadata for layout review',manager,today-14),
    (company,'coa','Sample carton quality certificate','harborline-demo-coa.pdf','product',carton,today+90,'Sample metadata for layout review',manager,today-10),
    (company,'inspection','Sample scanner inspection','harborline-demo-inspection.pdf','product',scanner,today+180,'Sample metadata for layout review',manager,today-6),
    (company,'other','DSCSA Sample Transaction Trace','harborline-demo-transaction-trace.pdf','lot',recall_lot,null,
      '{"dscsa_type":"TI","notes":"Sample transaction metadata for layout review"}',manager,today-4),
    (company,'license','Sample buyer documentation','harborline-demo-buyer-record.pdf','customer',buyer,today+17,'Sample metadata for layout review',manager,today-20);
  insert into public.service_items(tenant_id,name,description,default_price,estimated_minutes) values
    (company,'Sample Relabel Carton','Apply a replacement carton label',2.40,5),
    (company,'Sample Kit Repack','Repack a parcel starter kit',5.75,14),
    (company,'Sample Quality Inspection','Inspect a carton condition and record the result',9.50,22);

  insert into public.kits(id,tenant_id,product_id,name,description) values
    (kit,company,kit_product,'Sample Small Parcel Starter Kit','Two mailer cartons and one paper tape roll');
  insert into public.kit_components(tenant_id,kit_id,component_product_id,quantity)
    values(company,kit,carton,2),(company,kit,tape,1);
  perform public.create_production_job(kit_completed,kit,8,today,'Sample completed starter kit batch');
  perform public.update_production_job(kit_completed,'start',0,0);
  perform public.update_production_job(kit_completed,'complete',16.00,4.00);
  perform public.create_production_job(public.demo_fixture_id(company,'job-active'),kit,30,today+2,'Sample open production batch');
  perform public.update_production_job(public.demo_fixture_id(company,'job-active'),'start',0,0);
  perform public.create_production_job(public.demo_fixture_id(company,'job-planned'),kit,60,today+10,'Sample planned batch requiring more cartons');
  update public.lots as l set location_id=dc,zone_id=zone_bulk,location='HBR-B01'
    where l.tenant_id=company and l.id=(select j.output_lot_id from public.production_jobs j where j.id=kit_completed and j.tenant_id=company)
      and l.location_id is null;
  insert into public.bin_inventory(tenant_id,bin_id,product_id,lot_id,quantity)
    select company,bin_bulk,l.product_id,l.id,l.quantity_on_hand
    from public.lots l join public.production_jobs j on j.output_lot_id=l.id and j.tenant_id=l.tenant_id
    where l.tenant_id=company and j.id=kit_completed and l.location_id=dc
      and not exists (select 1 from public.bin_inventory bi where bi.tenant_id=company and bi.lot_id=l.id);

  insert into public.commerce_storefronts(tenant_id,name,curated) values(company,'Harborline Wholesale (Sample)',true);
  insert into public.commerce_catalog_products(tenant_id,product_id)
    select company,x from unnest(array[carton,labels,tape,kit_product,scanner]) x;
  insert into public.commerce_volume_prices(tenant_id,customer_id,product_id,minimum_quantity,unit_price) values
    (company,buyer,carton,25,1.67),(company,buyer_bulk,labels,10,9.45),(company,buyer_bulk,tape,12,7.62);

  insert into public.pos_registers(id,tenant_id,location_id,name) values
    (sample_register,company,dc,'Harborline Trade Counter (Sample)'),
    (public.demo_fixture_id(company,'annex-register'),company,annex,'South Quay Counter (Sample)');
  closed_shift := public.open_pos_shift(sample_register,120);
  perform public.post_register_cash_sale(closed_shift,public.demo_fixture_id(company,'sale-closed'),
    jsonb_build_array(jsonb_build_object('lineType','product','productId',tape,'quantity',2)), 'Sample cash customer',0,20);
  perform public.close_pos_shift(closed_shift,136.50,'Sample closed shift with a small variance');
  open_shift := public.open_pos_shift(sample_register,100);
  perform public.post_register_cash_sale(open_shift,public.demo_fixture_id(company,'sale-open'),
    jsonb_build_array(jsonb_build_object('lineType','product','productId',carton,'quantity',2)), 'Sample counter order',0,10);
  perform public.ship_inventory(public.demo_fixture_id(company,'annex-shipment'),
    jsonb_build_object('customer_id',buyer_bulk,'location_id',annex,'notes','Sample South Quay warehouse shipment',
    'lines',jsonb_build_array(jsonb_build_object('product_id',tape,'quantity',5,'unit_price',8.50))));

  insert into public.shipping_routing_rules(tenant_id,name,priority,country,min_weight_oz,max_weight_oz,carrier,max_delivery_days,preference) values
    (company,'Sample lightweight parcel',10,'US',0,48,null,5,'lowest_cost'),
    (company,'Sample expedited carton',20,'US',48,250,null,2,'fastest');
  insert into public.freight_loads(id,tenant_id,location_id,destination,carrier,equipment,planned_pickup,estimated_cost,
    tracking_reference,status,created_by,dispatched_at,delivered_at) values
    (ship_delivered,company,dc,'Seabreeze Market, Sample Harbor','Sample Harbor Freight','ltl',today-10,348,
      'HBR-DEMO-FREIGHT-DELIVERED','delivered',manager,today-10,today-8),
    (ship_planned,company,dc,'Juniper Fulfillment, Sample Harbor','Sample City Cartage','parcel',today+2,64,
      'HBR-DEMO-FREIGHT-PLANNED','planned',manager,null,null);
  insert into public.freight_load_shipments(tenant_id,load_id,shipment_id) values(company,ship_delivered,shipment_serial);
  insert into public.freight_load_orders(tenant_id,load_id,order_id) values(company,ship_planned,order_aging);

  insert into public.supplier_confirmations(id,tenant_id,po_id,token_hash,snapshot,created_at,expires_at,revoked_at,submitted_at,reply)
    values(linked_confirmation,company,po_late,md5(company::text||'retired-fixture')||md5(company::text||'no-public-link'),
      jsonb_build_object('order_number','HBR-DEMO-PO-LATE','company','Harborline Packaging Supply (Demo)',
        'items',jsonb_build_array(jsonb_build_object('id',po_late_line,'sku','HBR-DEMO-LABEL',
          'name','4 × 6 Thermal Label Roll (Sample)','open_quantity',120))),
      today-11,today-1,today-1,today-9,
      jsonb_build_object('name','Sample supplier contact','notes','Sample delayed delivery confirmation',
        'lines',jsonb_build_array(jsonb_build_object('id',po_late_line,'quantity',120,'delivery_date',today+1))));
  update public.inbound_notices set supplier_confirmation_id=linked_confirmation
    where id=notice and tenant_id=company;

  insert into public.cycle_count_rules(tenant_id,class,counts_per_year,interval_days,float_days,fiscal_start_month) values
    (company,'A',12,30,3,1),(company,'B',6,60,5,1),(company,'C',4,91,7,1),(company,'D',2,182,10,1)
    on conflict(tenant_id,class) do nothing;
  insert into public.cycle_count_plans(id,tenant_id,location_id,start_date,deadline,created_by,recurring)
    values(plan_id,company,dc,today-7,today+23,manager,true);
  insert into public.cycle_counts(id,tenant_id,count_number,location_id,status,count_type,is_blind,planned_date,completed_date,
    created_by,approved_by,approved_at,notes,created_at,plan_id) values
    (count_done,company,'HBR-DEMO-CC-POSTED',dc,'approved','cycle',true,today-4,today-4,manager,manager,today-4,
      'Sample cycle count completed without a variance',today-6,plan_id),
    (count_due,company,'HBR-DEMO-CC-OVERDUE',dc,'planned','cycle',true,today-2,null,manager,null,null,
      'Sample overdue pick-face cycle count',today-6,plan_id),
    (count_review,company,'HBR-DEMO-CC-REVIEW',dc,'pending_review','spot',true,today-1,today-1,manager,null,null,
      'Sample one-unit discrepancy for supervisor review',today-2,plan_id);
  insert into public.cycle_count_lines(id,tenant_id,count_id,product_id,lot_id,location,system_quantity,counted_quantity,
    reason_code,counted_by,counted_at,notes,count_bin_id,count_bin_version,count_lot_version)
  select public.demo_fixture_id(company,'count-line-' || c.id::text),company,c.id,bi.product_id,l.id,b.bin_code,bi.quantity,
    case when c.id=count_done then bi.quantity when c.id=count_review then greatest(0,bi.quantity-1) end,
    case when c.id=count_review then 'COUNT_VARIANCE' end,
    case when c.id in (count_done,count_review) then manager end,
    case when c.id in (count_done,count_review) then c.completed_date end,
    'Sample bin count',b.id,bi.updated_at,l.updated_at
  from public.cycle_counts c
  join public.bin_inventory bi on bi.tenant_id=c.tenant_id and
    ((c.id=count_done and bi.lot_id=tape_lot and bi.bin_id=bin_bulk)
      or (c.id=count_due and bi.lot_id=carton_lot and bi.bin_id=bin_pick)
      or (c.id=count_review and bi.lot_id=label_lot and bi.bin_id=bin_stage))
  join public.bins b on b.id=bi.bin_id and b.tenant_id=company
  join public.lots l on l.id=bi.lot_id and l.tenant_id=company
  where c.tenant_id=company and c.id in (count_done,count_due,count_review);

  perform public.set_order_reservation(order_aging,true);
  perform public.create_pick_batch(dc,array[order_wave,order_wave_two],manager);
  insert into public.scan_tasks(id,tenant_id,task_type,status,priority,title,instructions,assigned_to,assigned_by,assigned_at,
    location_id,bin_id,product_id,lot_id,source_bin_id,target_bin_id,requested_quantity,cycle_count_line_id)
  values
    (task_putaway,company,'putaway','assigned',2,'Put away sample shipping labels','Move six rolls from staging into reserve.',
      manager,manager,now()-interval '10 minutes',dc,bin_stage,labels,label_lot,bin_stage,bin_bulk,6,null),
    (public.demo_fixture_id(company,'task-count-open'),company,'cycle_count','assigned',1,'Count sample carton pick face','Count the units in the pick bin.',
      manager,manager,now()-interval '30 minutes',dc,bin_pick,carton,carton_lot,null,null,
      (select system_quantity from public.cycle_count_lines where tenant_id=company and count_id=count_due limit 1),
      public.demo_fixture_id(company,'count-line-' || count_due::text)),
    (public.demo_fixture_id(company,'task-verify-open'),company,'verify_stock','in_progress',2,'Verify sample tape stock','Check the reserve lot.',
      manager,manager,now()-interval '18 minutes',dc,bin_bulk,tape,tape_lot,null,null,5,null),
    (public.demo_fixture_id(company,'task-bin-open'),company,'verify_bin','pending',3,'Verify sample annex bin','Confirm the sample overflow bin location.',
      null,manager,null,annex,bin_annex,null,null,null,null,null,null);
  insert into public.scan_tasks(id,tenant_id,task_type,status,priority,title,instructions,assigned_to,assigned_by,assigned_at,
    location_id,bin_id,product_id,lot_id,requested_quantity,scanned_quantity,variance,result_notes,
    completed_by,started_at,completed_at,created_at,updated_at)
  select public.demo_fixture_id(company,'task-complete-' || g),company,'verify_stock','completed',2,
    'Sample reserve stock check ' || g,'Verify a portion of the reserve lot.',manager,manager,h.finished-interval '20 minutes',
    dc,bin_bulk,tape,tape_lot,g,g,0,'Sample verification complete',manager,
    h.finished-make_interval(mins=>3+g%7),h.finished,h.finished-interval '20 minutes',h.finished
  from generate_series(1,7) g cross join lateral (select now()-make_interval(days=>g%7,hours=>g) as finished) h;
  insert into public.scan_logs(tenant_id,task_id,scanned_by,scan_type,scanned_value,resolved_bin_id,resolved_product_id,resolved_lot_id,
    quantity,notes,scanned_at)
  select company,s.id,manager,'product','HBR-DEMO-TAPE',bin_bulk,tape,tape_lot,s.scanned_quantity,'Sample scan log',s.completed_at
    from public.scan_tasks s where s.tenant_id=company and s.title like 'Sample reserve stock check %';

  followup := public.create_delivery_exception_followup('carton',carton_exception,'return_to_sender');
  update public.warehouse_followups set owner_id=manager where tenant_id=company and id=followup;
  insert into public.warehouse_followups(id,tenant_id,kind,title,source_type,source_id,source_key,owner_id,due_date,resolved_at,created_at) values
    (public.demo_fixture_id(company,'followup-supplier'),company,'supplier','Sample follow-up on delayed label order','purchase_order',
      po_late,'harborline-sample-supplier',manager,today+1,null,today-2),
    (public.demo_fixture_id(company,'followup-transfer'),company,'transfer','Sample transfer receipt verified','transfer',
      transfer_completed,'harborline-sample-transfer',manager,today-6,today-6,today-7);
  insert into public.warehouse_followup_events(tenant_id,followup_id,actor_id,detail,created_at) values
    (company,public.demo_fixture_id(company,'followup-supplier'),manager,'Sample delivery appointment is still scheduled.',today-1),
    (company,public.demo_fixture_id(company,'followup-transfer'),manager,'Sample route receipt recorded with all 12 rolls accounted for.',today-6);

  insert into public.analytics_dashboards(tenant_id,user_id,name,metrics) values
    (company,manager,'Sample Daily Operations',array['late_purchase_orders','overdue_counts','aging_orders','carrier_exceptions']),
    (company,manager,'Sample Inventory Snapshot',array['units_in_stock','active_products']);
  insert into public.analytics_digest_preferences(tenant_id,user_id,cadence,email_delivery,csv_export) values
    (company,manager,'weekly',false,true)
    on conflict(tenant_id,user_id) do nothing;
  insert into public.analytics_digest_history(tenant_id,user_id,report_date,late_purchase_orders,overdue_counts,
    aging_orders,carrier_exceptions,csv_export,export_id)
    select company,manager,today,s.late_purchase_orders,s.overdue_counts,s.aging_orders,s.carrier_exceptions,true,
      public.demo_fixture_id(company,'digest-today') from public.analytics_exception_snapshot(company) s;
  insert into public.notification_preferences(tenant_id,user_id,notification_type,in_app,email)
    select company,manager,kind,true,false from unnest(enum_range(null::public.notification_type)) kind
    on conflict do nothing;
  insert into public.notifications(tenant_id,user_id,notification_type,priority,title,message,entity_type,entity_id,
    is_read,read_at,is_email_sent,created_at) values
    (company,manager,'po_overdue','medium','Sample overdue label purchase order','The label replenishment order is overdue.','purchase_order',po_late,false,null,true,now()-interval '1 hour'),
    (company,manager,'expiring_lot','high','Sample adhesive lot expiry','The annex adhesive lot expires in eight days.','lot',adhesive_lot,false,null,true,now()-interval '3 hours'),
    (company,manager,'low_stock','medium','Sample low stock on thermal labels','Review the current thermal label balance and open purchase orders.','product',labels,false,null,true,now()-interval '2 hours'),
    (company,manager,'quarantine','high','Sample lot awaiting quality review','Review the sample adhesive hold in the quality bin.','lot',held_lot,true,today-1,true,today-2);
  update public.products set notes=jsonb_build_object(
    'sample_notes','Display example only. No actual product assessment.',
    'prop65',jsonb_build_object('status','exempt','chemicals','[]'::jsonb,'warning_type',null,
      'warning_text','Sample assessment result','last_assessed_date',today-6,'assessed_by','Sample warehouse reviewer','audit_log','[]'::jsonb))::text
    where tenant_id=company and id=carton;


  -- Include an import that can be followed to a warehouse order and a load ready to dispatch.
  insert into public.woocommerce_connections(id,tenant_id,name,encrypted_secret,enabled)
    values(sample_store,company,'Harborline Sample Import History','disabled-demo-row',false);
  insert into public.woocommerce_imports(tenant_id,connection_id,external_id,order_id,payload)
    values(company,sample_store,42018,order_wave_two,'{"sample":true,"id":42018}'::jsonb);
  perform public.save_freight_load(ready_load,jsonb_build_object(
    'location_id',dc,'destination','Sample Harbor Wholesale Receiving','carrier','Sample Harbor Freight',
    'equipment','ltl','planned_pickup',now()+interval '2 days','estimated_cost',185.50
  ),array[public.demo_fixture_id(company,'history-shipment-0')],'{}'::uuid[]);

  perform set_config('request.jwt.claim.sub',coalesce(original_subject,''),true);
  return company;
end
$demo$;

revoke all on function public.demo_fixture_id(uuid,text), public.create_demo_workspace(uuid)
  from public,anon,authenticated;
grant execute on function public.create_demo_workspace(uuid) to service_role;

-- Keep the live stock ledger immutable. Only the owner of this table, in the
-- expiry function's transaction, may remove ledger entries for the demo being purged.
create or replace function public.prevent_movement_mutation() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
  if tg_op='DELETE' and old.tenant_id::text=current_setting('invexiqs.purging_demo_tenant',true)
    and current_user=pg_get_userbyid((select relowner from pg_class where oid=tg_relid)) then
    return old;
  end if;
  raise exception 'Stock movements are immutable. Cannot % records.', tg_op;
end
$$;

create function public.purge_expired_demo_workspaces(p_limit integer default 30) returns integer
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
revoke all on function public.purge_expired_demo_workspaces(integer) from public,anon,authenticated;
grant execute on function public.purge_expired_demo_workspaces(integer) to service_role;

commit;
