import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

let db: PGlite;
const admin = '10000000-0000-4000-8000-000000000001';
const manager = '10000000-0000-4000-8000-000000000002';
const staff = '10000000-0000-4000-8000-000000000003';
const other = '10000000-0000-4000-8000-000000000004';
let tenant: string, tenantB: string, product: string, customer: string;
async function login(id: string) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
  await db.exec('set role authenticated');
}
async function owner() { await db.exec('reset role'); }

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key, email text,
      raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function uuid_generate_v4() returns uuid language sql as $$select gen_random_uuid()$$;
    grant usage on schema auth,public to authenticated,service_role,anon;
    alter default privileges in schema public grant all on tables to authenticated,service_role;
    grant execute on function auth.uid() to public;`);
  for (const file of readdirSync('supabase/migrations').sort()) {
    const sql = readFileSync(`supabase/migrations/${file}`, 'utf8').replace(/create extension if not exists "uuid-ossp";/gi, '');
    await db.exec(sql);
  }
  await db.exec("update prelaunch_settings set signup_open=true");
  await db.query(`insert into auth.users values ($1,'admin@example.test','{"company_name":"Warehouse A","full_name":"Admin A"}'),
    ($2,'other@example.test','{"company_name":"Warehouse B","full_name":"Admin B"}')`, [admin, other]);
  tenant = (await db.query<{tenant_id: string}>('select tenant_id from users where id=$1',[admin])).rows[0].tenant_id;
  tenantB = (await db.query<{tenant_id: string}>('select tenant_id from users where id=$1',[other])).rows[0].tenant_id;
  await db.query(`insert into auth.users(id,email) values($1,'manager@example.test'),($2,'staff@example.test')`,[manager,staff]);
  await db.query(`insert into users(id,tenant_id,email,full_name,role) values($1,$3,'manager@example.test','Manager','manager'),($2,$3,'staff@example.test','Staff','staff')`,[manager,staff,tenant]);
  product = (await db.query<{id:string}>(`insert into products(tenant_id,name,sku) values($1,'Widget','SKU-1') returning id`,[tenant])).rows[0].id;
  customer = (await db.query<{id:string}>(`insert into customers(tenant_id,name) values($1,'Buyer') returning id`,[tenant])).rows[0].id;
});
afterAll(async () => { await db?.close(); });

describe('real PostgreSQL migrations and tenant boundaries', () => {
  it('provisions signup and trial in the same transaction', async () => {
    await owner();
    expect((await db.query('select * from tenant_billing where tenant_id=$1',[tenant])).rows).toHaveLength(1);
    await login(admin);
    expect((await db.query('select bootstrap_tenant($1,$2) as id',['Repeated','Admin'])).rows[0]).toEqual({id:tenant});
  });
  it('prevents managers promoting themselves', async () => {
    await login(manager);
    await expect(db.query("update users set role='admin' where id=$1",[manager])).rejects.toThrow('Administrator required');
  });
  it('prevents staff changing server-owned billing or tenant settings', async () => {
    await login(staff);
    await expect(db.query("update tenant_billing set status='active' where tenant_id=$1",[tenant])).rejects.toThrow();
    expect((await db.query('select id from tenants where id=$1',[tenantB])).rows).toHaveLength(0);
    expect((await db.query("update tenants set name='Stolen' where id=$1 returning id",[tenant])).rows).toHaveLength(0);
  });
  it('preserves integration state on an atomic public settings save', async () => {
    await owner();
    await db.query(`update tenants set settings='{"shopify":{"connected":true},"billing":{"status":"active"}}' where id=$1`,[tenant]);
    await login(admin);
    await db.query('select update_tenant_settings($1::jsonb,$2)',[JSON.stringify({address:'Warehouse street'}),'Warehouse A']);
    const settings = (await db.query<{settings:Record<string,unknown>}>('select settings from tenants where id=$1',[tenant])).rows[0].settings;
    expect(settings.shopify).toEqual({connected:true});
    await expect(db.query('select update_tenant_settings($1::jsonb)',[JSON.stringify({billing:{status:'active'}})])).rejects.toThrow('Unsupported settings');
  });
  it('rejects cross-tenant parent references', async () => {
    await owner();
    const supplier = (await db.query<{id:string}>('insert into suppliers(tenant_id,name) values($1,$2) returning id',[tenantB,'Other supplier'])).rows[0].id;
    await login(admin);
    await expect(db.query('update products set supplier_id=$1 where id=$2',[supplier,product])).rejects.toThrow('Related record belongs to another tenant');
  });
  it('revokes warehouse data access when a user is inactive', async () => {
    await owner();await db.query('update users set is_active=false where id=$1',[staff]);
    await login(staff);expect((await db.query('select * from products')).rows).toHaveLength(0);
    await owner();await db.query('update users set is_active=true where id=$1',[staff]);
  });
});

describe('atomic warehouse posting', () => {
  const receiveId='20000000-0000-4000-8000-000000000001';
  it('retries receipt without duplicating stock or movements', async () => {
    await login(admin);
    const receipt=JSON.stringify({product_id:product,quantity:10,lot_number:'LOT-ATOMIC',cost_at_receipt:2});
    const first=await db.query('select receive_inventory($1,$2::jsonb) as result',[receiveId,receipt]);
    const second=await db.query('select receive_inventory($1,$2::jsonb) as result',[receiveId,receipt]);
    expect(first.rows).toEqual(second.rows);
    expect((await db.query('select quantity_on_hand from lots where lot_number=$1',['LOT-ATOMIC'])).rows).toEqual([{quantity_on_hand:10}]);
    expect((await db.query("select id from stock_movements where reference_number='LOT-ATOMIC'")).rows).toHaveLength(1);
  });
  it('rolls back the order and all stock updates on insufficient stock', async () => {
    await login(admin);
    await expect(db.query('select ship_inventory($1,$2::jsonb)',['20000000-0000-4000-8000-000000000002',JSON.stringify({customer_id:customer,lines:[{product_id:product,quantity:11,unit_price:5}]})])).rejects.toThrow('Insufficient available stock');
    expect((await db.query('select quantity_on_hand from lots where lot_number=$1',['LOT-ATOMIC'])).rows).toEqual([{quantity_on_hand:10}]);
    expect((await db.query('select * from sales_orders')).rows).toHaveLength(0);
  });
  it('ships once, decrements stock, and replays the same result', async () => {
    await login(admin);
    const id='20000000-0000-4000-8000-000000000003';
    const payload=JSON.stringify({customer_id:customer,lines:[{product_id:product,quantity:3,unit_price:5}]});
    const a=await db.query('select ship_inventory($1,$2::jsonb) as result',[id,payload]);
    expect((await db.query('select ship_inventory($1,$2::jsonb) as result',[id,payload])).rows).toEqual(a.rows);
    expect((await db.query('select quantity_on_hand from lots where lot_number=$1',['LOT-ATOMIC'])).rows).toEqual([{quantity_on_hand:7}]);
  });
  it('blocks expired trials at the database operation boundary', async () => {
    await owner();await db.query("update tenant_billing set trial_ends_at=now()-interval '1 day' where tenant_id=$1",[tenant]);
    await login(admin);
    await expect(db.query('select receive_inventory($1,$2::jsonb)',['20000000-0000-4000-8000-000000000004',JSON.stringify({product_id:product,quantity:1,lot_number:'EXPIRED-TRIAL'})])).rejects.toThrow('active subscription');
    await owner();await db.query("update tenant_billing set trial_ends_at=now()+interval '14 days' where tenant_id=$1",[tenant]);
  });
});

describe('billing event protection', () => {
  it('does not expose the webhook writer to clients', async () => {
    await login(admin);
    await expect(db.query('select apply_billing_event($1,$2,$3,$4::jsonb)',['fake',1,tenant,'{}'])).rejects.toThrow('permission denied');
  });
  it('deduplicates and ignores older events atomically', async () => {
    await owner();
    const payload=JSON.stringify({plan:'starter',status:'active',stripe_customer_id:'cus_fixture',stripe_subscription_id:'sub_fixture',stripe_price_id:'price_fixture'});
    expect((await db.query('select apply_billing_event($1,$2,$3,$4::jsonb) as applied',['evt_fixture',100,tenant,payload])).rows[0]).toEqual({applied:true});
    expect((await db.query('select apply_billing_event($1,$2,$3,$4::jsonb) as applied',['evt_fixture',100,tenant,payload])).rows[0]).toEqual({applied:false});
    await db.query('select apply_billing_event($1,$2,$3,$4::jsonb)',['evt_old',99,tenant,JSON.stringify({...JSON.parse(payload),status:'canceled'})]);
    expect((await db.query('select status from tenant_billing where tenant_id=$1',[tenant])).rows[0]).toEqual({status:'active'});
  });
});


describe('Shopify imports and privacy', () => {
  it('does not allow browser clients to read credentials', async () => {
    await login(admin);
    await expect(db.query('select * from integration_credentials')).rejects.toThrow('permission denied');
    await expect(db.query('select * from tenant_api_keys')).rejects.toThrow('permission denied');
  });
  it('imports a complete order once without decrementing stock', async () => {
    await owner();
    await db.query('select save_shopify_connection($1,$2,$3,$4)',[tenant,'fixture.myshopify.com','iv:encrypted:tag','Fixture shop']);
    const order=JSON.stringify({id:123,customer:{email:'buyer@example.test',first_name:'Buyer'},line_items:[{sku:'SKU-1',quantity:2,price:'5.00'}]});
    const before=(await db.query('select quantity_on_hand from lots where lot_number=$1',['LOT-ATOMIC'])).rows;
    const a=await db.query('select import_shopify_order($1,$2::jsonb,$3) as id',[tenant,order,'shopify-event-1']);
    expect((await db.query('select import_shopify_order($1,$2::jsonb,$3) as id',[tenant,order,'shopify-event-1'])).rows).toEqual(a.rows);
    expect((await db.query('select quantity_on_hand from lots where lot_number=$1',['LOT-ATOMIC'])).rows).toEqual(before);
    expect((await db.query('select * from sales_order_lines where order_id=$1',[(a.rows[0] as {id:string}).id])).rows).toHaveLength(1);
  });
  it('rolls back imports with unmapped SKUs and allows retry', async () => {
    await owner();
    const order=JSON.stringify({id:124,customer:{email:'buyer@example.test'},line_items:[{sku:'UNMAPPED',quantity:1,price:'5'}]});
    await expect(db.query('select import_shopify_order($1,$2::jsonb,$3)',[tenant,order,'shopify-event-2'])).rejects.toThrow('map every order SKU');
    expect((await db.query("select * from sales_orders where order_number='SHOPIFY-124'")).rows).toHaveLength(0);
    expect((await db.query("select * from webhook_events where event_id='shopify-event-2'")).rows).toHaveLength(0);
  });
  it('redacts customer PII and erases the token on uninstall', async () => {
    await owner();
    await db.query('select process_shopify_privacy($1,$2,$3,$4,$5)',[tenant,'fixture.myshopify.com','customers/redact','privacy-event-1','buyer@example.test']);
    expect((await db.query("select * from customers where email='buyer@example.test'")).rows).toHaveLength(0);
    await db.query('select disconnect_shopify($1)',[tenant]);
    expect((await db.query("select encrypted_token,connected from integration_credentials where tenant_id=$1 and provider='shopify'",[tenant])).rows[0]).toEqual({encrypted_token:null,connected:false});
  });
});

describe('customer portal authorization and price integrity', () => {
  it('rejects uninvited accounts and ignores client prices', async () => {
    await owner();
    const buyer='10000000-0000-4000-8000-000000000005';
    await db.query("insert into auth.users(id,email) values($1,'portal@example.test')",[buyer]);
    const buyerCustomer=(await db.query<{id:string}>("insert into customers(tenant_id,name,email) values($1,'Portal Buyer','portal@example.test') returning id",[tenant])).rows[0].id;
    await login(buyer);
    await expect(db.query('select portal_place_order($1,$2,$3::jsonb)',['30000000-0000-4000-8000-000000000001',buyerCustomer,JSON.stringify([{product_id:product,quantity:2,unit_price:0}])])).rejects.toThrow('Portal access required');
    await owner();await db.query('select grant_portal_access($1,$2)',[tenant,buyerCustomer]);await db.query('update products set price=7 where id=$1',[product]);
    await login(buyer);
    const placed=await db.query<{result:{order_id:string}}>('select portal_place_order($1,$2,$3::jsonb) as result',['30000000-0000-4000-8000-000000000001',buyerCustomer,JSON.stringify([{product_id:product,quantity:2,unit_price:0}])]);
    await owner();
    expect((await db.query('select unit_price from sales_order_lines where order_id=$1',[placed.rows[0].result.order_id])).rows[0]).toEqual({unit_price:'7.0000'});
  });
});


describe('staff cost protection', () => {
  it('hides raw costs while exposing a tenant-scoped scanner catalog', async () => {
    await login(staff);
    expect((await db.query('select cost from products')).rows).toHaveLength(0);
    expect((await db.query('select cost_at_receipt from lots')).rows).toHaveLength(0);
    const safe=(await db.query('select * from staff_products')).rows;
    expect(safe.length).toBeGreaterThan(0);
    expect(safe[0]).not.toHaveProperty('cost');
    expect((await db.query('select * from staff_lots')).rows[0]).not.toHaveProperty('cost_at_receipt');
    expect((await db.query('select * from staff_products where tenant_id=$1',[tenantB])).rows).toHaveLength(0);
    await expect(db.query("update users set access_level='full',role='admin' where id=$1",[staff])).rejects.toThrow();
  });
  it('keeps costs available to managers', async () => {
    await login(manager);
    expect((await db.query('select cost from products where id=$1',[product])).rows).toHaveLength(1);
  });
  it('blocks arbitrary staff inventory writes and finance RPCs', async () => {
    await login(staff);
    await expect(db.query('insert into lots(tenant_id,product_id,lot_number,quantity_on_hand) values($1,$2,$3,1)',[tenant,product,'STAFF-BYPASS'])).rejects.toThrow();
    await expect(db.query('select receive_inventory($1,$2::jsonb)',['40000000-0000-4000-8000-000000000001',JSON.stringify({product_id:product,quantity:1,lot_number:'STAFF-BYPASS'})])).rejects.toThrow('Manager required');
  });
});


describe('receiving, quarantine and floor-task posting', () => {
  it('receives a PO once and creates exactly one put-away task', async () => {
    await owner();
    const location=(await db.query<{id:string}>("insert into locations(tenant_id,name,code) values($1,'Receiving','RCV') returning id",[tenant])).rows[0].id;
    const supplier=(await db.query<{id:string}>("insert into suppliers(tenant_id,name) values($1,'Supplier') returning id",[tenant])).rows[0].id;
    const po=(await db.query<{id:string}>("insert into purchase_orders(tenant_id,po_number,supplier_id,status,created_by) values($1,'PO-TEST',$2,'approved',$3) returning id",[tenant,supplier,admin])).rows[0].id;
    const line=(await db.query<{id:string}>('insert into po_lines(tenant_id,po_id,product_id,quantity_ordered,unit_cost) values($1,$2,$3,4,2) returning id',[tenant,po,product])).rows[0].id;
    await login(manager);
    const args=['50000000-0000-4000-8000-000000000001',po,location,JSON.stringify([{po_line_id:line,quantity_to_receive:4,lot_number:'PO-LOT'}])];
    await db.query('select receive_purchase_order($1,$2,$3,$4::jsonb)',args);
    await db.query('select receive_purchase_order($1,$2,$3,$4::jsonb)',args);
    expect((await db.query("select quantity_on_hand from lots where lot_number='PO-LOT'")).rows).toEqual([{quantity_on_hand:4}]);
    expect((await db.query('select id from scan_tasks where product_id=$1',[product])).rows).toHaveLength(1);
    expect((await db.query('select status from purchase_orders where id=$1',[po])).rows[0]).toEqual({status:'received'});
  });
  it('does not let staff start another worker’s task', async () => {
    await owner();
    const task=(await db.query<{id:string}>('select id from scan_tasks where product_id=$1',[product])).rows[0].id;
    await db.query('update scan_tasks set assigned_to=$1 where id=$2',[manager,task]);
    await login(staff);await expect(db.query('select start_scan_task($1)',[task])).rejects.toThrow('not assigned');
    await owner();await db.query('update scan_tasks set assigned_to=$1 where id=$2',[staff,task]);
    const location=(await db.query<{id:string}>("select id from locations where code='RCV' and tenant_id=$1",[tenant])).rows[0].id;
    await db.query("insert into bins(tenant_id,location_id,bin_code) values($1,$2,'A-01')",[tenant,location]);
    await login(staff);await db.query('select start_scan_task($1)',[task]);
    await db.query('select complete_scan_task($1,$2,$3,$4,$5,$6::jsonb)',[task,4,null,null,'A-01','[{"value":"SKU-1"},{"value":"A-01"}]']);
    expect((await db.query('select quantity from bin_inventory where tenant_id=$1',[tenant])).rows).toEqual([{quantity:4}]);
    await db.query('select complete_scan_task($1,$2,$3,$4,$5,$6::jsonb)',[task,4,null,null,'A-01','[{"value":"A-01"}]']);
    expect((await db.query('select quantity from bin_inventory where tenant_id=$1',[tenant])).rows).toEqual([{quantity:4}]);
  });
  it('quarantine destruction updates both lot and bin stock once', async () => {
    await owner();
    const lot=(await db.query<{id:string}>("select id from lots where lot_number='PO-LOT'")).rows[0].id;
    const hold=(await db.query<{id:string}>("insert into quarantine_holds(tenant_id,lot_id,product_id,reason,quantity,held_by) values($1,$2,$3,'Damaged',2,$4) returning id",[tenant,lot,product,admin])).rows[0].id;
    await login(manager);await db.query('select resolve_quarantine($1,$2,$3)',[hold,'destroyed','Damaged goods confirmed']);
    await db.query('select resolve_quarantine($1,$2,$3)',[hold,'destroyed','Retry']);
    expect((await db.query('select quantity_on_hand from lots where id=$1',[lot])).rows[0]).toEqual({quantity_on_hand:2});
    expect((await db.query('select quantity from bin_inventory where lot_id=$1',[lot])).rows[0]).toEqual({quantity:2});
  });
});


describe('return, assembly and cash posting integrity', () => {
  it('posts incoming and outgoing returns in the correct direction once', async () => {
    await owner();
    const lot=(await db.query<{id:string}>("select id from lots where lot_number='PO-LOT'")).rows[0].id;
    const supplier=(await db.query<{id:string}>("select id from suppliers where tenant_id=$1 and name='Supplier'",[tenant])).rows[0].id;
    await login(manager);
    const outgoing=JSON.stringify({return_type:'supplier_rma',supplier_id:supplier,reason:'Vendor return',lines:[{product_id:product,lot_id:lot,quantity:1,disposition:'return_to_supplier'}]});
    await db.query('select process_return($1,$2::jsonb)',['60000000-0000-4000-8000-000000000001',outgoing]);
    expect((await db.query('select quantity_on_hand from lots where id=$1',[lot])).rows[0]).toEqual({quantity_on_hand:1});
    const incoming=JSON.stringify({return_type:'customer_return',customer_id:customer,reason:'Customer return',lines:[{product_id:product,lot_id:lot,quantity:2,disposition:'restock'}]});
    await db.query('select process_return($1,$2::jsonb)',['60000000-0000-4000-8000-000000000002',incoming]);
    await db.query('select process_return($1,$2::jsonb)',['60000000-0000-4000-8000-000000000002',incoming]);
    expect((await db.query('select quantity_on_hand from lots where id=$1',[lot])).rows[0]).toEqual({quantity_on_hand:3});
  });
  it('rolls back insufficient kit assembly and carries component cost into output', async () => {
    await owner();
    const kitProduct=(await db.query<{id:string}>("insert into products(tenant_id,name,sku) values($1,'Kit','KIT-TEST') returning id",[tenant])).rows[0].id;
    const kit=(await db.query<{id:string}>("insert into kits(tenant_id,product_id,name) values($1,$2,'Test kit') returning id",[tenant,kitProduct])).rows[0].id;
    await db.query('insert into kit_components(tenant_id,kit_id,component_product_id,quantity) values($1,$2,$3,2)',[tenant,kit,product]);
    await login(manager);
    const before=(await db.query('select sum(quantity_on_hand) as qty from lots where product_id=$1',[product])).rows;
    await expect(db.query('select assemble_kit($1,$2,$3,$4)',['60000000-0000-4000-8000-000000000003',kit,9999,'Test'])).rejects.toThrow('Insufficient available component stock');
    expect((await db.query('select sum(quantity_on_hand) as qty from lots where product_id=$1',[product])).rows).toEqual(before);
    await db.query('select assemble_kit($1,$2,$3,$4)',['60000000-0000-4000-8000-000000000004',kit,1,'Test']);
    const output=(await db.query<{quantity_on_hand:number,cost_at_receipt:string}>('select quantity_on_hand,cost_at_receipt from lots where product_id=$1',[kitProduct])).rows[0];
    expect(output.quantity_on_hand).toBe(1);expect(Number(output.cost_at_receipt)).toBe(4);
  });
  it('cash checkout uses catalog prices and decrements stock exactly once', async () => {
    await login(manager);
    const before=Number((await db.query<{qty:string}>('select sum(quantity_on_hand) as qty from lots where product_id=$1',[product])).rows[0].qty);
    const items=JSON.stringify([{lineType:'product',productId:product,quantity:1,unitPrice:0,discount:0}]);
    const args=['60000000-0000-4000-8000-000000000005',items,'Cash buyer',0,10];
    const sale=await db.query<{sale:{total:number,change:number}}>('select post_cash_sale($1,$2::jsonb,$3,$4,$5) as sale',args);
    expect(Number(sale.rows[0].sale.total)).toBe(7);expect(Number(sale.rows[0].sale.change)).toBe(3);
    await db.query('select post_cash_sale($1,$2::jsonb,$3,$4,$5)',args);
    expect(Number((await db.query<{qty:string}>('select sum(quantity_on_hand) as qty from lots where product_id=$1',[product])).rows[0].qty)).toBe(before-1);
  });
  it('enforces paid plan resource caps in SQL', async () => {
    await login(manager);
    await expect(db.query("insert into locations(tenant_id,name,code) values($1,'Extra warehouse','EXTRA')",[tenant])).rejects.toThrow('Plan limit reached');
  });
});


describe('partial transfer accounting', () => {
  it('removes dispatched stock from pickable inventory and receives cumulatively', async () => {
    await owner();await db.query("update tenant_billing set plan='professional' where tenant_id=$1",[tenant]);
    const source=(await db.query<{id:string}>("select id from locations where tenant_id=$1 and code='RCV'",[tenant])).rows[0].id;
    const destination=(await db.query<{id:string}>("insert into locations(tenant_id,name,code) values($1,'Destination','DST') returning id",[tenant])).rows[0].id;
    const sourceLot=(await db.query<{id:string}>('insert into lots(tenant_id,product_id,lot_number,quantity_on_hand,location_id,cost_at_receipt) values($1,$2,$3,5,$4,3) returning id',[tenant,product,'TRANSFER-BATCH',source])).rows[0].id;
    const transfer=(await db.query<{id:string}>("insert into transfers(tenant_id,transfer_number,from_location_id,to_location_id,initiated_by) values($1,'TR-TEST',$2,$3,$4) returning id",[tenant,source,destination,admin])).rows[0].id;
    const line=(await db.query<{id:string}>('insert into transfer_lines(tenant_id,transfer_id,product_id,lot_id,quantity) values($1,$2,$3,$4,2) returning id',[tenant,transfer,product,sourceLot])).rows[0].id;
    await login(manager);await db.query('select dispatch_transfer($1)',[transfer]);await db.query('select dispatch_transfer($1)',[transfer]);
    expect((await db.query('select quantity_on_hand from lots where id=$1',[sourceLot])).rows[0]).toEqual({quantity_on_hand:3});
    const receipt=JSON.stringify([{id:line,quantity_received:1}]);
    await db.query('select receive_transfer($1,$2::jsonb)',[transfer,receipt]);await db.query('select receive_transfer($1,$2::jsonb)',[transfer,receipt]);
    expect((await db.query("select quantity_on_hand from lots where lot_number='TRANSFER-BATCH' and location_id=$1",[destination])).rows[0]).toEqual({quantity_on_hand:1});
    expect((await db.query('select status from transfers where id=$1',[transfer])).rows[0]).toEqual({status:'in_transit'});
    await db.query('select receive_transfer($1,$2::jsonb)',[transfer,JSON.stringify([{id:line,quantity_received:2}])]);
    expect((await db.query('select status from transfers where id=$1',[transfer])).rows[0]).toEqual({status:'received'});
    expect((await db.query("select quantity_on_hand from lots where lot_number='TRANSFER-BATCH' and location_id=$1",[destination])).rows[0]).toEqual({quantity_on_hand:2});
  });
});


describe('fulfill existing orders', () => {
  it('uses stored quantities and reuses the existing order rather than creating a duplicate', async () => {
    await owner();
    const order=(await db.query<{id:string}>("insert into sales_orders(tenant_id,customer_id,order_number,status,created_by) values($1,$2,'EXISTING-FULFILL','confirmed',$3) returning id",[tenant,customer,admin])).rows[0].id;
    await db.query('insert into sales_order_lines(tenant_id,order_id,product_id,quantity_ordered,unit_price) values($1,$2,$3,2,7)',[tenant,order,product]);
    await login(manager);
    const before=Number((await db.query<{qty:string}>('select sum(quantity_on_hand) as qty from lots where product_id=$1',[product])).rows[0].qty);
    const payload=JSON.stringify({order_id:order,customer_id:customer,lines:[{product_id:product,quantity:999,unit_price:0}]});
    const result=await db.query<{result:{order_id:string}}>('select ship_inventory($1,$2::jsonb) as result',['70000000-0000-4000-8000-000000000001',payload]);
    expect(result.rows[0].result.order_id).toBe(order);
    await db.query('select ship_inventory($1,$2::jsonb)',['70000000-0000-4000-8000-000000000002',payload]);
    expect(Number((await db.query<{qty:string}>('select sum(quantity_on_hand) as qty from lots where product_id=$1',[product])).rows[0].qty)).toBe(before-2);
    expect((await db.query('select * from shipments where order_id=$1',[order])).rows).toHaveLength(1);
    expect((await db.query('select quantity_shipped,unit_price from sales_order_lines where order_id=$1',[order])).rows[0]).toEqual({quantity_shipped:2,unit_price:'7.0000'});
  });
});

describe('commercial reliability upgrades',()=>{
  it('shares atomic rate limits and rejects direct user access',async()=>{
    await login(admin);await expect(db.query("select consume_api_limit('fixture',2,60)")).rejects.toThrow();
    await db.exec('reset role;set role service_role');
    expect((await db.query<{allowed:boolean}>("select consume_api_limit('fixture',2,60) as allowed")).rows[0].allowed).toBe(true);
    expect((await db.query<{allowed:boolean}>("select consume_api_limit('fixture',2,60) as allowed")).rows[0].allowed).toBe(true);
    expect((await db.query<{allowed:boolean}>("select consume_api_limit('fixture',2,60) as allowed")).rows[0].allowed).toBe(false);
  });
  it('scopes the order desk by tenant and excludes product costs',async()=>{
    await login(admin);const data=(await db.query<{result:{orders:unknown[];total:number}}>("select list_order_desk('', 'all', 0) as result")).rows[0].result;
    expect(data.total).toBeGreaterThan(0);expect(JSON.stringify(data)).not.toContain('cost');
    await login(other);expect((await db.query<{result:{total:number}}>("select list_order_desk('', 'all', 0) as result")).rows[0].result.total).toBe(0);
    await login(staff);await expect(db.query('select list_order_desk()')).rejects.toThrow('Manager required');
  });
  it('binds a label purchase to one order and recovers without buying again',async()=>{
    await owner();const order=(await db.query<{id:string}>("insert into sales_orders(tenant_id,customer_id,order_number,status) values($1,$2,'LABEL-LOCK','confirmed') returning id",[tenant,customer])).rows[0].id;
    await db.query("insert into shipping_quotes(shipment_id,tenant_id,rates) values('shp_lock',$1,'[{\"id\":\"rate_one\"}]'),('shp_other',$1,'[{\"id\":\"rate_one\"}]')",[tenant]);
    await db.exec('set role service_role');
    const claim=(await db.query<{claim:{mode:string;token:string}}>("select claim_label_purchase($1,$2,'shp_lock','rate_one') as claim",[tenant,order])).rows[0].claim;expect(claim.mode).toBe('buy');
    expect((await db.query<{claim:{mode:string}}>("select claim_label_purchase($1,$2,'shp_lock','rate_one') as claim",[tenant,order])).rows[0].claim.mode).toBe('busy');
    await expect(db.query("select claim_label_purchase($1,$2,'shp_other','rate_one')",[tenant,order])).rejects.toThrow('already has a label');
    await db.query("update shipping_quotes set lease_until=now()-interval '1 second' where shipment_id='shp_lock'");
    const recovered=(await db.query<{claim:{mode:string;token:string}}>("select claim_label_purchase($1,$2,'shp_lock','rate_one') as claim",[tenant,order])).rows[0].claim;expect(recovered.mode).toBe('recover');
    const result=JSON.stringify({id:'shp_lock',tracking_code:'TEST-TRACK',label_url:'https://example.test/label',rate:{id:'rate_one',carrier:'Fixture',rate:'5.00'}});
    await expect(db.query("select complete_label_purchase($1,'shp_lock',$2,$3)",[tenant,claim.token,result])).rejects.toThrow('lease expired');
    await db.query("select complete_label_purchase($1,'shp_lock',$2,$3)",[tenant,recovered.token,result]);
    expect((await db.query<{claim:{mode:string}}>("select claim_label_purchase($1,$2,'shp_lock','rate_one') as claim",[tenant,order])).rows[0].claim.mode).toBe('cached');
    await owner();expect((await db.query<{tracking_number:string}>('select tracking_number from sales_orders where id=$1',[order])).rows[0].tracking_number).toBe('TEST-TRACK');
  });
  it('requires physical serial scans and allocates the scanned lot',async()=>{
    await owner();const serialProduct=(await db.query<{id:string}>("insert into products(tenant_id,name,sku,is_serial_tracked) values($1,'Serialized','SERIAL-PHYSICAL',true) returning id",[tenant])).rows[0].id;
    await login(admin);
    for(const [index,serial] of ['PHYSICAL-A','PHYSICAL-B'].entries()) await db.query('select receive_inventory($1,$2)',[`90000000-0000-4000-8000-00000000000${index+1}`,JSON.stringify({product_id:serialProduct,quantity:1,lot_number:serial,expiration_date:`2099-01-0${index+1}`,serial_numbers:[serial]})]);
    const shipment={customer_id:customer,lines:[{product_id:serialProduct,quantity:1,unit_price:5}]};
    await expect(db.query('select ship_inventory($1,$2)',['90000000-0000-4000-8000-000000000003',JSON.stringify(shipment)])).rejects.toThrow('Scan one serial');
    await db.query('select ship_inventory($1,$2)',['90000000-0000-4000-8000-000000000003',JSON.stringify({...shipment,serial_numbers:{[serialProduct]:['PHYSICAL-B']}})]);
    expect((await db.query<{serial_number:string;is_shipped:boolean}>('select serial_number,is_shipped from serial_numbers where product_id=$1 order by serial_number',[serialProduct])).rows).toEqual([{serial_number:'PHYSICAL-A',is_shipped:false},{serial_number:'PHYSICAL-B',is_shipped:true}]);
    await expect(db.query('select ship_inventory($1,$2)',['90000000-0000-4000-8000-000000000004',JSON.stringify({...shipment,serial_numbers:{[serialProduct]:['PHYSICAL-B']}})])).rejects.toThrow('Scanned serial is unavailable');
  });
});

describe('accounting and integration jobs',()=>{
 it('denies browser access to private accounting snapshots and job payloads',async()=>{
  await login(admin);for(const table of ['accounting_exports','accounting_mappings','integration_jobs'])await expect(db.query(`select * from ${table}`)).rejects.toThrow();
 });
 it('freezes an idempotent invoice snapshot and requires all mappings',async()=>{
  await owner();const order=(await db.query<{id:string}>(
    "select result->>'order_id' id from inventory_operations where tenant_id=$1 and request_id='20000000-0000-4000-8000-000000000003'",[tenant])).rows[0].id;
  await db.exec('set role service_role');await expect(db.query("select prepare_accounting_invoice($1,$2,'request')",[tenant,order])).rejects.toThrow('Map the customer');
  await db.query("insert into accounting_mappings values($1,'customer',$2,'10',null),($1,'product',$3,'20','NON')",[tenant,customer,product]);
  const first=(await db.query<{r:{snapshot:unknown}}>("select prepare_accounting_invoice($1,$2,'request') as r",[tenant,order])).rows[0].r;
  await db.query("update accounting_mappings set remote_id='21' where tenant_id=$1 and entity_type='product'",[tenant]);
  const second=(await db.query<{r:{snapshot:unknown}}>("select prepare_accounting_invoice($1,$2,'changed') as r",[tenant,order])).rows[0].r;
  expect(second).toEqual(first);await expect(db.query("select prepare_accounting_invoice($1,$2,'other')",[tenantB,order])).rejects.toThrow('Only shipped orders');
 });
 it('claims durable jobs once and recovers expired leases',async()=>{
  await owner();await db.query("insert into integration_jobs(tenant_id,provider,event_id,payload) values($1,'shopify','job-fixture','{\"order_id\":\"123\"}')",[tenant]);await db.exec('set role service_role');
  const first=(await db.query<{job:{id:string;attempts:number;lease_token:string}}>('select claim_integration_job() as job')).rows[0].job;expect(first.attempts).toBe(1);
  expect((await db.query<{job:unknown}>('select claim_integration_job() as job')).rows[0].job).toBeNull();
  await db.query("update integration_jobs set lease_until=now()-interval '1 second' where id=$1",[first.id]);
  const second=(await db.query<{job:{attempts:number;lease_token:string}}>('select claim_integration_job() as job')).rows[0].job;expect(second.attempts).toBe(2);expect(second.lease_token).not.toBe(first.lease_token);
 });
});

describe('embedded and tracking boundaries',()=>{
 it('links only a live member of the exact connected tenant, consumes the challenge, and revokes on disconnect',async()=>{
  await owner();await db.query("update integration_credentials set connected=true where tenant_id=$1 and provider='shopify'",[tenant]);
  await db.query("insert into shopify_link_challenges(challenge_hash,shop_domain,shopify_user_id) values('link-fixture','fixture.myshopify.com','123')");
  await login(other);await expect(db.query("select link_shopify_identity('link-fixture')")).rejects.toThrow('another warehouse');
  await login(staff);await expect(db.query("select link_shopify_identity('link-fixture')")).rejects.toThrow('Manager account required');
  await login(admin);expect((await db.query<{shop:string}>("select link_shopify_identity('link-fixture') as shop")).rows[0].shop).toBe('fixture.myshopify.com');
  await expect(db.query("select link_shopify_identity('link-fixture')")).rejects.toThrow('Link expired');
  await owner();await db.query("update integration_credentials set connected=false where tenant_id=$1 and provider='shopify'",[tenant]);expect((await db.query('select * from shopify_identity_links')).rows).toHaveLength(0);
 });
 it('keeps delivery status separate from physical shipping and ignores older tracking states',async()=>{
  await owner();await db.query("update shipping_quotes set purchased=purchased||'{\"tracker_id\":\"trk_fixture\"}' where shipment_id='shp_lock'");await db.exec('set role service_role');
  await db.query("select apply_shipping_tracking('evt_new','trk_fixture','delivered','2026-11-16T12:00:00Z')");
  await db.query("select apply_shipping_tracking('evt_old','trk_fixture','in_transit','2026-11-15T12:00:00Z')");
  await db.query("select apply_shipping_tracking('evt_new','trk_fixture','delivered','2026-11-16T12:00:00Z')");
  await owner();expect((await db.query<{status:string;delivery_status:string}>("select status,delivery_status from sales_orders where order_number='LABEL-LOCK'")).rows[0]).toEqual({status:'confirmed',delivery_status:'delivered'});
 });
});

describe('stock publishing outbox',()=>{
 it('deducts unshipped commitments, excludes expired stock, and does not lose concurrent revisions',async()=>{
  await owner();const prod=(await db.query<{id:string}>("insert into products(tenant_id,name,sku) values($1,'Publishable','OUTBOX-TEST') returning id",[tenant])).rows[0].id;
  await db.query("update integration_credentials set connected=true where tenant_id=$1 and provider='shopify'",[tenant]);
  await db.query("insert into shopify_inventory_mappings values($1,$2,'gid://shopify/ProductVariant/77','gid://shopify/InventoryItem/88','gid://shopify/Location/99',true)",[tenant,prod]);
  await login(admin);await db.query('select receive_inventory($1,$2)',['91000000-0000-4000-8000-000000000001',JSON.stringify({product_id:prod,quantity:10,lot_number:'OUTBOX-LOT'})]);
  await owner();const oid=(await db.query<{id:string}>("insert into sales_orders(tenant_id,customer_id,order_number,status) values($1,$2,'OUTBOX-ORDER','confirmed') returning id",[tenant,customer])).rows[0].id;
  await db.query('insert into sales_order_lines(tenant_id,order_id,product_id,quantity_ordered,unit_price) values($1,$2,$3,3,5)',[tenant,oid,prod]);
  await db.exec('set role service_role');expect((await db.query<{qty:number}>('select stock_publish_quantity($1,$2) as qty',[tenant,prod])).rows[0].qty).toBe(7);
  await db.query("update integration_jobs set status='complete' where payload->>'kind' is distinct from 'inventory'");
  const job=(await db.query<{j:{id:string;lease_token:string;revision:number}}>('select claim_integration_job() as j')).rows[0].j;
  await owner();await db.query("update lots set expiration_date=current_date-1 where lot_number='OUTBOX-LOT'");
  await db.exec('set role service_role');expect((await db.query<{qty:number}>('select stock_publish_quantity($1,$2) as qty',[tenant,prod])).rows[0].qty).toBe(0);
  await db.query('select finish_integration_job($1,$2,$3,true)',[job.id,job.lease_token,job.revision]);
  expect((await db.query<{status:string}>('select status from integration_jobs where id=$1',[job.id])).rows[0].status).toBe('pending');
 });
});

describe('atomic lot dispositions',()=>{
 it('removes stock once, preserves audit quantities, and blocks unsafe donations',async()=>{
  await login(admin);const received=(await db.query<{r:{lot_id:string}}>('select receive_inventory($1,$2) as r',['92000000-0000-4000-8000-000000000001',JSON.stringify({product_id:product,quantity:5,lot_number:'DISPOSITION-TEST'})])).rows[0].r.lot_id;
  const args=['92000000-0000-4000-8000-000000000002',received,2,'consume','Consignment consumption'];
  await db.query('select post_lot_disposition($1,$2,$3,$4,$5)',args);await db.query('select post_lot_disposition($1,$2,$3,$4,$5)',args);
  expect((await db.query<{quantity_on_hand:number}>('select quantity_on_hand from lots where id=$1',[received])).rows[0].quantity_on_hand).toBe(3);
  await db.query("select post_lot_disposition($1,$2,0,'recall','Lot recalled')",['92000000-0000-4000-8000-000000000003',received]);
  await expect(db.query("select post_lot_disposition($1,$2,1,'donate','Donation','{\"recipient\":\"Fixture\"}')",['92000000-0000-4000-8000-000000000004',received])).rejects.toThrow('cannot be consumed or donated');
  expect((await db.query<{quantity:number}>("select quantity from stock_movements where lot_id=$1 and movement_type='recall'",[received])).rows[0].quantity).toBe(0);
 });
});

describe('shipping account connection isolation',()=>{
 it('allows only one in-flight setup and denies direct user claims',async()=>{
  await login(admin);await expect(db.query('select claim_shipping_connection($1)',[tenant])).rejects.toThrow();
  await db.exec('reset role;set role service_role');const first=(await db.query<{lease:string}>('select claim_shipping_connection($1) as lease',[tenant])).rows[0].lease;expect(first).toBeTruthy();
  expect((await db.query<{lease:string|null}>('select claim_shipping_connection($1) as lease',[tenant])).rows[0].lease).toBeNull();
 });
});

describe('accounting source boundaries',()=>{
 it('blocks Shopify and paid POS exports until their full financial reconciliation is supported',async()=>{
  await owner();
  for(const [number,notes] of [['SHOPIFY-999999','Imported from Shopify'],['PAID-POS-FIXTURE','Cash POS sale: fixture']]){
   const order=(await db.query<{id:string}>("insert into sales_orders(tenant_id,customer_id,order_number,status,notes) values($1,$2,$3,'shipped',$4) returning id",[tenant,customer,number,notes])).rows[0].id;
   await db.exec('set role service_role');await expect(db.query("select prepare_accounting_invoice($1,$2,'source-boundary')",[tenant,order])).rejects.toThrow('require payment, tax, discount and freight reconciliation');
   expect((await db.query('select * from accounting_exports where order_id=$1',[order])).rows).toHaveLength(0);await owner();
  }
 });
});

describe('staff floor-only data access',()=>{
 it('hides all sales-order records and peer profiles while retaining safe product lookup',async()=>{
  await owner();expect((await db.query('select * from sales_orders where tenant_id=$1',[tenant])).rows.length).toBeGreaterThan(0);
  await db.query("insert into scan_logs(tenant_id,task_id,scanned_by,scan_type,scanned_value) select tenant_id,id,$1,'verify_stock','peer-fixture' from scan_tasks where tenant_id=$2 limit 1",[admin,tenant]);
  await login(staff);expect((await db.query('select * from sales_orders')).rows).toHaveLength(0);
  expect((await db.query('select * from scan_logs where scanned_by=$1',[admin])).rows).toHaveLength(0);expect((await db.query('select * from sales_order_lines')).rows).toHaveLength(0);
  expect((await db.query('select id from users where id=$1',[admin])).rows).toHaveLength(0);expect((await db.query('select id from users where id=$1',[staff])).rows).toHaveLength(1);
  expect((await db.query('select id from staff_products where id=$1',[product])).rows).toHaveLength(1);
 });
});

describe('purchase order discrepancies', () => {
  it('records 96 delivered, puts away 92 usable, and leaves four missing without duplicating the receipt', async () => {
    await owner();
    const location = (await db.query<{id: string}>(
      "insert into locations(tenant_id,name,code) values($1,'Receiving review','RCV-REVIEW') returning id", [tenant],
    )).rows[0].id;
    const supplier = (await db.query<{id: string}>(
      "insert into suppliers(tenant_id,name) values($1,'Discrepancy supplier') returning id", [tenant],
    )).rows[0].id;
    const po = (await db.query<{id: string}>(
      "insert into purchase_orders(tenant_id,po_number,supplier_id,status) values($1,'PO-DISCREPANCY',$2,'sent') returning id",
      [tenant, supplier],
    )).rows[0].id;
    const line = (await db.query<{id: string}>(
      'insert into po_lines(tenant_id,po_id,product_id,quantity_ordered,unit_cost) values($1,$2,$3,100,2) returning id',
      [tenant, po, product],
    )).rows[0].id;
    await login(manager);
    const payload = {
      po_line_id: line, quantity_to_receive: 92, damaged_quantity: 4, confirmed_shortage: true,
      lot_number: 'REVIEW-LOT', discrepancy_note: 'Check supplier disposition for damage and the outstanding units.',
    };
    const rpc = 'select receive_purchase_order($1,$2,$3,$4::jsonb)';
    const requestId = '50000000-0000-4000-8000-000000000081';
    await expect(db.query(rpc, [requestId, po, location, JSON.stringify([{ ...payload, damaged_quantity: 9 }])]))
      .rejects.toThrow('overage');
    const args = [requestId, po, location, JSON.stringify([payload])];
    await db.query(rpc, args);
    await db.query(rpc, args);
    expect((await db.query('select quantity_received from po_lines where id=$1', [line])).rows)
      .toEqual([{quantity_received: 96}]);
    expect((await db.query('select status from purchase_orders where id=$1', [po])).rows)
      .toEqual([{status: 'partial'}]);
    expect((await db.query("select quantity_on_hand from lots where lot_number='REVIEW-LOT'")).rows)
      .toEqual([{quantity_on_hand: 92}]);
    expect((await db.query("select requested_quantity from scan_tasks where title='Put away lot REVIEW-LOT'")).rows)
      .toEqual([{requested_quantity: 92}]);
    expect((await db.query('select usable_quantity, damaged_quantity, remaining_quantity, confirmed_shortage from po_receiving_discrepancies where po_id=$1', [po])).rows)
      .toEqual([{usable_quantity: 92, damaged_quantity: 4, remaining_quantity: 4, confirmed_shortage: true}]);
    await login(other);
    expect((await db.query('select po_id from po_receiving_discrepancies where po_id=$1', [po])).rows).toEqual([]);
  });
});

describe('warehouse execution workflows', () => {
  it('moves approved pick-bin stock and guards competing reservations and carton posts', async () => {
    const createRow = async (statement: string, values: unknown[]) =>
      (await db.query<{id: string}>(statement, values)).rows[0].id;
    await owner();
    await db.query("update tenant_billing set plan='enterprise' where tenant_id=$1",[tenant]);
    const item = await createRow("insert into products(tenant_id,name,sku) values($1,'Execution item','EXEC-1') returning id",[tenant]);
    const location = await createRow("insert into locations(tenant_id,name,code) values($1,'Execution warehouse','EXEC') returning id",[tenant]);
    const primary = await createRow("insert into bins(tenant_id,location_id,bin_code) values($1,$2,'EXEC-PICK') returning id",[tenant,location]);
    const reserve = await createRow("insert into bins(tenant_id,location_id,bin_code) values($1,$2,'EXEC-BULK') returning id",[tenant,location]);
    const lot = await createRow("insert into lots(tenant_id,product_id,lot_number,location_id,quantity_on_hand) values($1,$2,'EXEC-LOT',$3,10) returning id",[tenant,item,location]);
    const assignment = await createRow('insert into product_bin_assignments(tenant_id,product_id,bin_id,max_quantity) values($1,$2,$3,8) returning id',[tenant,item,primary]);
    await db.query('insert into bin_inventory(tenant_id,bin_id,product_id,lot_id,quantity) values($1,$2,$3,$4,10)',[tenant,reserve,item,lot]);
    const order = await createRow("insert into sales_orders(tenant_id,customer_id,order_number,status) values($1,$2,'EXEC-ORDER','confirmed') returning id",[tenant,customer]);
    const competing = await createRow("insert into sales_orders(tenant_id,customer_id,order_number,status) values($1,$2,'EXEC-OTHER','confirmed') returning id",[tenant,customer]);
    await db.query('insert into sales_order_lines(tenant_id,order_id,product_id,quantity_ordered) values($1,$2,$4,6),($1,$3,$4,5)',[tenant,order,competing,item]);

    await login(manager);
    expect((await db.query('select suggested_quantity,source_code,target_code from pick_bin_replenishment() where assignment_id=$1',[assignment])).rows)
      .toEqual([{ suggested_quantity: 8, source_code: 'EXEC-BULK', target_code: 'EXEC-PICK' }]);
    const task = (await db.query<{id:string}>('select approve_pick_bin_replenishment($1,$2) id',[assignment,staff])).rows[0].id;
    expect((await db.query('select approve_pick_bin_replenishment($1,$2) id',[assignment,staff])).rows).toEqual([{id:task}]);
    await login(staff);
    await db.query('select start_scan_task($1)',[task]);
    await db.query("select complete_scan_task($1,8,null,'EXEC-BULK','EXEC-PICK',$2::jsonb)",[task,JSON.stringify([{value:'EXEC-1'}])]);
    expect((await db.query('select quantity from bin_inventory where bin_id=$1 and product_id=$2',[primary,item])).rows).toEqual([{quantity:8}]);
    await expect(db.query('select set_order_reservation($1,true)',[order])).rejects.toThrow('Manager required');

    await login(manager);
    await db.query('select set_order_reservation($1,true)',[order]);
    await expect(db.query('select set_order_reservation($1,true)',[competing])).rejects.toThrow('Cannot reserve');
    expect((await db.query('select on_hand,reserved_other,reserved_for_order from order_reservation_status($1)',[competing])).rows)
      .toEqual([{on_hand:10,reserved_other:6,reserved_for_order:0}]);
    const post = 'select ship_inventory($1,$2::jsonb) result';
    const request = '88888888-0000-4000-8000-000000000001';
    await expect(db.query(post,[request,JSON.stringify({order_id:competing})])).rejects.toThrow('reserved for another order');
    await expect(db.query(post,[request,JSON.stringify({order_id:order,tracking_number:'TRACK',cartons:[{number:'C1',scans:['WRONG']} ]})]))
      .rejects.toThrow('Packed items must match');
    expect((await db.query('select quantity_on_hand from lots where id=$1',[lot])).rows).toEqual([{quantity_on_hand:10}]);
    const payload = JSON.stringify({order_id:order,tracking_number:'TRACK',cartons:[
      {number:'C1',scans:Array(3).fill('EXEC-1')},{number:'C2',tracking:'TRACK-2',scans:Array(3).fill('EXEC-1')},
    ]});
    const first = await db.query(post,[request,payload]);
    expect((await db.query(post,[request,payload])).rows).toEqual(first.rows);
    expect((await db.query("select carton_number,tracking_number from shipment_cartons where tracking_number like 'TRACK%' order by carton_number")).rows)
      .toEqual([{carton_number:'C1',tracking_number:'TRACK'},{carton_number:'C2',tracking_number:'TRACK-2'}]);
    expect((await db.query('select quantity_on_hand from lots where id=$1',[lot])).rows).toEqual([{quantity_on_hand:4}]);
    expect((await db.query('select quantity from order_reservations where order_id=$1',[order])).rows).toEqual([]);
    const competingLine = (await db.query<{id: string}>(
      'select id from sales_order_lines where order_id=$1', [competing])).rows[0].id;
    const partial = JSON.stringify({order_id:competing,order_quantities:{[competingLine]:2},
      cartons:[{number:'P1',scans:['EXEC-1'],carrier_label_pending:true},{number:'P2',scans:['EXEC-1'],carrier_label_pending:true}]});
    const postPartial = 'select ship_local_order_quantities($1,$2::jsonb) result';
    const partialRequest = '88888888-0000-4000-8000-000000000002';
    await expect(db.query(postPartial,[partialRequest,JSON.stringify({order_id:competing,order_quantities:{[competingLine]:6}})]))
      .rejects.toThrow('Invalid shipment quantity');
    await expect(db.query(postPartial,[partialRequest,JSON.stringify({order_id:competing,order_quantities:{[competingLine]:2}})]))
      .rejects.toThrow('Scan items into cartons');
    const partialResult = await db.query<{result:{has_backorder:boolean}}>(postPartial,[partialRequest,partial]);
    expect(partialResult.rows[0].result.has_backorder).toBe(true);
    expect((await db.query(postPartial,[partialRequest,partial])).rows).toEqual(partialResult.rows);
    expect((await db.query('select status from sales_orders where id=$1',[competing])).rows).toEqual([{status:'picking'}]);
    expect((await db.query('select quantity_shipped from sales_order_lines where id=$1',[competingLine])).rows)
      .toEqual([{quantity_shipped:2}]);
    expect((await db.query('select quantity_on_hand from lots where id=$1',[lot])).rows).toEqual([{quantity_on_hand:2}]);
    await owner();
    const cartons = (await db.query<{id:string}>(`select c.id from shipment_cartons c
      join shipments s on s.id=c.shipment_id where s.order_id=$1 order by c.carton_number`,[competing])).rows;
    expect(cartons).toHaveLength(2);
    for (const [index, carton] of cartons.entries()) {
      const providerShipment = `shp_carton${index}`;
      await db.query(`insert into shipping_quotes(shipment_id,tenant_id,rates,order_id,carton_id)
        values($1,$2,'[{"id":"rate_test"}]',$3,$4)`, [providerShipment,tenant,competing,carton.id]);
      const claim = (await db.query<{result:{mode:string;token:string}}>(
        "select claim_carton_label_purchase($1,$2,$3,'rate_test',$4) result",
        [tenant,competing,providerShipment,carton.id])).rows[0].result;
      expect(claim.mode).toBe('buy');
      await db.query('select complete_label_purchase($1,$2,$3,$4)',[tenant,providerShipment,claim.token,JSON.stringify({
        id:providerShipment,rate:{id:'rate_test'}, label_url:'https://example.test/label',
        tracking_code:`CARTON-${index}`,tracker_id:`tracker-${index}`,
      })]);
      expect((await db.query<{result:{mode:string}}>(
        "select claim_carton_label_purchase($1,$2,$3,'rate_test',$4) result",
        [tenant,competing,providerShipment,carton.id])).rows[0].result.mode).toBe('cached');
    }
    await db.query(`insert into shipping_quotes(shipment_id,tenant_id,rates,order_id,carton_id)
      values('shp_duplicate',$1,'[{"id":"rate_test"}]',$2,$3)`,[tenant,competing,cartons[0].id]);
    await expect(db.query("select claim_carton_label_purchase($1,$2,'shp_duplicate','rate_test',$3)",
      [tenant,competing,cartons[0].id])).rejects.toThrow('Carton is unavailable');
    await expect(db.query("select claim_label_purchase($1,$2,'shp_duplicate','rate_test')",
      [tenant,competing])).rejects.toThrow('Quote or rate not found');
    await db.query("select apply_shipping_tracking('evt_carton','tracker-0','delivered',now())");
    expect((await db.query('select delivery_status from shipment_cartons where id=$1',[cartons[0].id])).rows)
      .toEqual([{delivery_status:'delivered'}]);
    expect((await db.query('select delivery_status from sales_orders where id=$1',[competing])).rows)
      .toEqual([{delivery_status:null}]);
    await login(manager);
    const restRequest = '88888888-0000-4000-8000-000000000003';
    await expect(db.query(post,[restRequest,JSON.stringify({order_id:competing})]))
      .rejects.toThrow('Insufficient available stock');
    await owner();
    await db.query('update lots set quantity_on_hand=quantity_on_hand+1 where id=$1',[lot]);
    await login(manager);
    await db.query(post,[restRequest,JSON.stringify({order_id:competing})]);
    expect((await db.query('select status from sales_orders where id=$1',[competing])).rows).toEqual([{status:'shipped'}]);
    expect((await db.query('select quantity_shipped from sales_order_lines where id=$1',[competingLine])).rows)
      .toEqual([{quantity_shipped:5}]);
    expect((await db.query('select id from shipments where order_id=$1',[competing])).rows).toHaveLength(2);
    await login(other);
    expect((await db.query("select id from shipment_cartons where tracking_number='TRACK'")).rows).toEqual([]);
  });

  it('accounts for transfer damage and missing units and keeps resolution history', async () => {
    const createRow = async (statement: string, values: unknown[]) =>
      (await db.query<{id: string}>(statement,values)).rows[0].id;
    await owner();
    const origin = await createRow("insert into locations(tenant_id,name,code) values($1,'Execution source','EXEC-SRC') returning id",[tenant]);
    const destination = await createRow("insert into locations(tenant_id,name,code) values($1,'Execution store','EXEC-DST') returning id",[tenant]);
    const lot = await createRow("insert into lots(tenant_id,product_id,lot_number,location_id,quantity_on_hand) values($1,$2,'EXEC-TRANSFER-LOT',$3,10) returning id",[tenant,product,origin]);
    const transfer = await createRow("insert into transfers(tenant_id,transfer_number,from_location_id,to_location_id,status) values($1,'EXEC-TRANSFER',$2,$3,'pending') returning id",[tenant,origin,destination]);
    const line = await createRow('insert into transfer_lines(tenant_id,transfer_id,product_id,lot_id,quantity) values($1,$2,$3,$4,10) returning id',[tenant,transfer,product,lot]);
    await login(manager);
    await db.query('select dispatch_transfer($1)',[transfer]);
    const receipt = 'select review_transfer_receipt($1,$2,$3::jsonb)';
    const first = ['88888888-0000-4000-8000-000000000011',transfer,JSON.stringify([{id:line,usable:7,damaged:1,missing:2,note:'Carton was damaged'}])];
    await db.query(receipt,first);
    await db.query(receipt,first);
    expect((await db.query('select quantity_received,quantity_damaged from transfer_stock where transfer_line_id=$1',[line])).rows)
      .toEqual([{quantity_received:7,quantity_damaged:1}]);
    expect((await db.query('select status from transfers where id=$1',[transfer])).rows).toEqual([{status:'in_transit'}]);
    expect((await db.query("select quantity_on_hand from lots where location_id=$1 and lot_number='EXEC-TRANSFER-LOT'",[destination])).rows)
      .toEqual([{quantity_on_hand:7}]);
    const [{id: followup}] = (await db.query<{id:string}>('select id from warehouse_followups where source_id=$1',[transfer])).rows;
    await db.query("select save_warehouse_followup($1,'transfer','',null,null,$2,current_date,'Received missing units the next day',true)",[followup,manager]);
    expect((await db.query('select owner_id,resolved_at is not null as resolved from warehouse_followups where id=$1',[followup])).rows)
      .toEqual([{owner_id:manager,resolved:true}]);
    expect((await db.query('select id from warehouse_followup_events where followup_id=$1',[followup])).rows).toHaveLength(2);
    await db.query(receipt,['88888888-0000-4000-8000-000000000012',transfer,JSON.stringify([{id:line,usable:2}])]);
    expect((await db.query('select status from transfers where id=$1',[transfer])).rows).toEqual([{status:'received'}]);
    expect((await db.query("select quantity_on_hand from lots where location_id=$1 and lot_number='EXEC-TRANSFER-LOT'",[destination])).rows)
      .toEqual([{quantity_on_hand:9}]);
    await login(other);
    expect((await db.query('select id from warehouse_followups where id=$1',[followup])).rows).toEqual([]);
  });
});

describe('self-serve warehouse setup', () => {
  it('sets up a new tenant once, rolls back bad imports, and posts bin stock once on receipt retry', async () => {
    const ownerId = '90000000-0000-4000-8000-000000000001';
    await owner();
    await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)', [
      ownerId, 'setup@example.test', JSON.stringify({ company_name: 'Setup fixture', full_name: 'Setup admin' }),
    ]);
    await login(ownerId);
    const setup = 'select setup_first_warehouse($1,$2,$3) as id';
    const warehouse = (await db.query<{ id: string }>(setup, ['Setup fixture','Main warehouse','America/New_York'])).rows[0].id;
    expect((await db.query(setup, ['Setup fixture','Main warehouse','America/New_York'])).rows).toEqual([{ id: warehouse }]);
    const bins = (await db.query<{ id: string; bin_code: string }>('select id,bin_code from bins where location_id=$1 order by bin_code',[warehouse])).rows;
    expect(bins.map(bin => bin.bin_code)).toEqual(['RECEIVING', 'STARTER']);
    const importer = 'select import_setup_inventory($1,$2,$3::jsonb,$4) as count';
    const request = '90000000-0000-4000-8000-000000000002';
    const products = JSON.stringify([{ sku:'BOX-100',name:'Shipping box',lot_tracked:true }]);
    await db.query(importer,[request,null,products,'products']);
    const [{id: skuId}] = (await db.query<{id:string}>("select id from products where sku='BOX-100'")).rows;
    const openingId = '90000000-0000-4000-8000-000000000003';
    const opening = { sku:'BOX-100',bin:'STARTER',quantity:25,lot:'COUNT-1' };
    await expect(db.query(importer,[openingId,warehouse,JSON.stringify([opening,{...opening,bin:'DOES-NOT-EXIST'}]),'opening'])).rejects.toThrow('needs an active bin');
    expect((await db.query("select id from lots where lot_number='COUNT-1'")).rows).toEqual([]);
    const openingArgs = [openingId,warehouse,JSON.stringify([opening]),'opening'];
    await db.query(importer,openingArgs);
    await db.query(importer,openingArgs);
    const receiving = 'select receive_inventory_to_bin($1,$2::jsonb,$3)';
    const receipt = ['90000000-0000-4000-8000-000000000004',JSON.stringify({
      product_id:skuId,quantity:3,lot_number:'FIRST-RECEIPT',
    }),bins[0].id];
    await db.query(receiving, receipt);
    await db.query(receiving, receipt);
    expect((await db.query('select quantity from bin_inventory where product_id=$1 order by quantity',[skuId])).rows)
      .toEqual([{quantity:3},{quantity:25}]);
    await login(other);
    await expect(db.query(receiving,['90000000-0000-4000-8000-000000000005',receipt[1],bins[0].id])).rejects.toThrow('active receiving bin');
  });
});

describe('public prelaunch registration', () => {
  it('holds warehouse access until launch and then creates the workspace once', async () => {
    const pending = '10000000-0000-4000-8000-000000000099';
    await owner();
    await db.exec('update prelaunch_settings set signup_open=false');
    await db.query(`insert into auth.users(id,email,raw_user_meta_data)
      values($1,'early@example.test','{"company_name":"Early Distributor","full_name":"Early Buyer","organization_profile":{"address":"12 Example Road","business_phone":"2025550180","plan":"enterprise"}}')`,[pending]);
    expect((await db.query('select id from users where id=$1',[pending])).rows).toEqual([]);
    await login(pending);
    expect((await db.query('select prelaunch_status() status')).rows).toEqual([{status:'paused'}]);
    await expect(db.query('select * from prelaunch_registrations')).rejects.toThrow('permission denied');
    await expect(db.query("select bootstrap_tenant('Override','Override')")).rejects.toThrow('paused');
    await login(admin);
    expect((await db.query('select prelaunch_status() status')).rows).toEqual([{status:'none'}]);
    await owner();
    await db.exec('update prelaunch_settings set signup_open=true');
    await login(pending);
    expect((await db.query('select prelaunch_status() status')).rows).toEqual([{status:'open'}]);
    const first = await db.query("select bootstrap_tenant('','') tenant");
    expect((await db.query("select bootstrap_tenant('','') tenant")).rows).toEqual(first.rows);
    expect((await db.query('select name from tenants')).rows).toEqual([{name:'Early Distributor'}]);
    expect((await db.query("select settings->>'address' as address, settings->>'business_phone' as phone, settings->>'plan' as plan from tenants")).rows)
      .toEqual([{address:'12 Example Road',phone:'2025550180',plan:null}]);
    await db.query(`select update_tenant_settings('{"address":"New Company Address","business_phone":""}')`);
    expect((await db.query("select settings->>'address' address from tenants")).rows)
      .toEqual([{address:'New Company Address'}]);
    expect((await db.query('select prelaunch_status() status')).rows).toEqual([{status:'none'}]);
  });
});

describe('cutover and purchase planning', () => {
  it('imports contacts once, forecasts eligible stock, and saves complete drafts atomically', async () => {
    const importId='99999999-0000-4000-8000-000000000010';
    const draftId='99999999-0000-4000-8000-000000000011';
    const rows=JSON.stringify([{name:'Cutover Supplier',email:'cutover@example.test'}]);
    await login(manager);
    const importSql="select import_setup_contacts($1,'suppliers',$2) total";
    expect((await db.query(importSql,[importId,rows])).rows).toEqual([{total:1}]);
    expect((await db.query(importSql,[importId,rows])).rows).toEqual([{total:1}]);
    await expect(db.query(importSql,[importId,JSON.stringify([{name:'Different Supplier'}])])).rejects.toThrow('already been used');
    const supplierId=(await db.query<{id:string}>("select id from suppliers where name='Cutover Supplier'")).rows[0].id;
    const p=(await db.query<{id:string}>("insert into products(tenant_id,sku,name,supplier_id,lead_time_days,cost) values($1,'PLAN-1','Planning item',$2,7,2) returning id",[tenant,supplierId])).rows[0].id;
    const open=(await db.query<{id:string}>("insert into sales_orders(tenant_id,order_number,customer_id,status) values($1,'PLAN-SO',$2,'confirmed') returning id",[tenant,customer])).rows[0].id;
    await db.query("insert into sales_order_lines(tenant_id,order_id,product_id,quantity_ordered,quantity_shipped) values($1,$2,$3,9,2)",[tenant,open,p]);
    const po=(await db.query<{id:string}>("insert into purchase_orders(tenant_id,po_number,supplier_id,status,expected_date) values($1,'PLAN-IN',$2,'sent',current_date+3) returning id",[tenant,supplierId])).rows[0].id;
    await db.query("insert into po_lines(tenant_id,po_id,product_id,quantity_ordered,quantity_received) values($1,$2,$3,5,1)",[tenant,po,p]);
    expect((await db.query('select eligible_stock,open_demand,due_inbound,lead_days from purchase_projection() where product_id=$1',[p])).rows)
      .toEqual([{eligible_stock:0,open_demand:7,due_inbound:4,lead_days:7}]);
    const payload=JSON.stringify([{product_id:p,quantity:10}]);
    const draftSql='select create_projected_draft_pos($1,$2) total';
    expect((await db.query(draftSql,[draftId,payload])).rows).toEqual([{total:1}]);
    expect((await db.query(draftSql,[draftId,payload])).rows).toEqual([{total:1}]);
    expect((await db.query("select quantity_ordered from po_lines inner join purchase_orders on po_lines.po_id=purchase_orders.id where product_id=$1 and purchase_orders.status='draft'",[p])).rows)
      .toEqual([{quantity_ordered:10}]);
    await login(other);
    expect((await db.query('select product_id from purchase_projection() where product_id=$1',[p])).rows).toEqual([]);
  });
});

describe('carton void, cutover drafts, and pack receiving', () => {
  it('requests a refund once and releases the carton only after carrier confirmation', async () => {
    await owner();
    const quote = (await db.query<{shipment_id:string;carton_id:string}>(
      "select shipment_id,carton_id from shipping_quotes where shipment_id='shp_carton1'")).rows[0];
    const rpc = "select claim_carton_void($1,$2,$3) result";
    const first = (await db.query<{result:{submit:boolean;token:string}}>(rpc,[tenant,quote.shipment_id,true])).rows[0].result;
    expect(first.submit).toBe(true);
    expect((await db.query(rpc,[tenant,quote.shipment_id,true])).rows).toEqual([{result:{status:'busy'}}]);
    await db.query("select finish_carton_void($1,$2,$3,'submitted')",[tenant,quote.shipment_id,first.token]);
    expect((await db.query("select tracking_number from shipment_cartons where id=$1",[quote.carton_id])).rows).toEqual([{tracking_number:'CARTON-1'}]);
    const retry = (await db.query<{result:{submit:boolean;token:string}}>(rpc,[tenant,quote.shipment_id,true])).rows[0].result;
    expect(retry.submit).toBe(false);
    await db.query("select finish_carton_void($1,$2,$3,'refunded')",[tenant,quote.shipment_id,retry.token]);
    expect((await db.query("select purchase_state from shipping_quotes where shipment_id=$1",[quote.shipment_id])).rows).toEqual([{purchase_state:'voided'}]);
    expect((await db.query("select tracking_number from shipment_cartons where id=$1",[quote.carton_id])).rows).toEqual([{tracking_number:''}]);
  });

  it('imports remaining open quantities as replay-safe drafts without posting inventory', async () => {
    const request = '99999999-0000-4000-8000-000000000020';
    const rows = JSON.stringify([{order_number:'CUTOVER-SO-1',party:'Buyer',sku:'SKU-1',quantity:7,unit_amount:'4.2500'}]);
    await login(manager);
    const sql = "select import_cutover_order_drafts($1,'sales_orders',$2) total";
    expect((await db.query(sql,[request,rows])).rows).toEqual([{total:1}]);
    expect((await db.query(sql,[request,rows])).rows).toEqual([{total:1}]);
    expect((await db.query(`select o.status,l.quantity_ordered,l.quantity_shipped from sales_orders o
      join sales_order_lines l on o.id=l.order_id where o.order_number='CUTOVER-SO-1'`)).rows)
      .toEqual([{status:'draft',quantity_ordered:7,quantity_shipped:0}]);
  });

  it('validates the displayed pack factor and receives whole stock units', async () => {
    await owner();
    const conversion = (await db.query<{id:string}>(`insert into product_uom_conversions(tenant_id,product_id,uom_name,conversion_factor)
      values($1,$2,'test-case',12) returning id`,[tenant,product])).rows[0].id;
    await login(manager);
    const request = '99999999-0000-4000-8000-000000000021';
    const receipt = JSON.stringify({product_id:product,lot_number:'PACK-RECEIPT',quantity:2,cost_at_receipt:1});
    const sql = 'select receive_pack_units($1,$2,null,$3,$4)';
    await expect(db.query(sql,[request,receipt,conversion,10])).rejects.toThrow('receiving unit has changed');
    await db.query(sql,[request,receipt,conversion,12]);
    await db.query(sql,[request,receipt,conversion,12]);
    expect((await db.query("select quantity_on_hand from lots where lot_number='PACK-RECEIPT'")).rows).toEqual([{quantity_on_hand:24}]);
  });
});

describe('Shopify partials, pallet codes, and shared picking', () => {
  it('preserves locally shipped Shopify units on import replay and fences writeback attempts', async () => {
    const order = { id:20901, customer:{ email:'split@example.test',first_name:'Split' }, line_items:[{sku:'SKU-1',quantity:4,price:'5.00'}] };
    await owner();
    await db.query('select save_shopify_connection($1,$2,$3,$4)',[tenant,'fixture.myshopify.com','iv:encrypted:tag','Fixture shop']);
    const ref = (await db.query<{id:string}>('select import_shopify_order($1,$2,$3) id',[tenant,JSON.stringify(order),'split-import-1'])).rows[0].id;
    const line = (await db.query<{id:string}>('select id from sales_order_lines where order_id=$1',[ref])).rows[0].id;
    await db.query("insert into lots(tenant_id,product_id,lot_number,quantity_on_hand) values($1,$2,'SHOP-SPLIT-LOT',6)",[tenant,product]);
    await login(manager);
    const posted = (await db.query<{result:{shipment_id:string}}>('select ship_order_quantities($1,$2) result',[
      '99999999-0000-4000-8000-000000000030',JSON.stringify({order_id:ref,order_quantities:{[line]:2},tracking_number:'TRACK-SPLIT-1',
        cartons:[{number:'C1',scans:['SKU-1','SKU-1'],pallet_code:'pal-001'}]})])).rows[0].result;
    expect((await db.query('select pallet_code from shipment_cartons where shipment_id=$1',[posted.shipment_id])).rows).toEqual([{pallet_code:'PAL-001'}]);
    await owner();
    await db.query('select import_shopify_order($1,$2,$3)',[tenant,JSON.stringify({ ...order,fulfillment_status:'partial',line_items:[{...order.line_items[0],fulfillable_quantity:2}]}),'split-import-2']);
    expect((await db.query('select quantity_ordered,quantity_shipped from sales_order_lines where id=$1',[line])).rows).toEqual([{quantity_ordered:4,quantity_shipped:2}]);
    const claim = (await db.query<{id:string;lease_token:string}>(
      "update integration_jobs set status='running',lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes' where event_id=$1 returning id,lease_token",
      ['fulfillment:'+posted.shipment_id])).rows[0];
    const attempt = 'select mark_split_fulfillment_attempt($1,$2) allowed';
    expect((await db.query(attempt,[claim.id,claim.lease_token])).rows).toEqual([{allowed:true}]);
    expect((await db.query(attempt,[claim.id,claim.lease_token])).rows).toEqual([{allowed:false}]);
  });

  it('reserves shared batch stock, verifies the assigned tote, and blocks a short pick from shipping', async () => {
    await owner();
    const row = async (sql:string,args:unknown[]) => (await db.query<{ id:string }>(sql,args)).rows[0].id;
    const item=await row("insert into products(tenant_id,name,sku,is_lot_tracked) values($1,'Pick item','BATCH-1',false) returning id",[tenant]);
    const location=await row("insert into locations(tenant_id,name,code) values($1,'Batch test warehouse','BATCH') returning id",[tenant]);
    const bin=await row("insert into bins(tenant_id,location_id,bin_code) values($1,$2,'BATCH-BIN') returning id",[tenant,location]);
    const lot=await row("insert into lots(tenant_id,product_id,location_id,lot_number,quantity_on_hand) values($1,$2,$3,'BATCH-LOT',8) returning id",[tenant,item,location]);
    await db.query('insert into bin_inventory(tenant_id,bin_id,product_id,lot_id,quantity) values($1,$2,$3,$4,8)',[tenant,bin,item,lot]);
    const a=await row("insert into sales_orders(tenant_id,customer_id,order_number,status) values($1,$2,'BATCH-A','confirmed') returning id",[tenant,customer]);
    const b=await row("insert into sales_orders(tenant_id,customer_id,order_number,status) values($1,$2,'BATCH-B','confirmed') returning id",[tenant,customer]);
    await db.query('insert into sales_order_lines(tenant_id,order_id,product_id,quantity_ordered) values($1,$2,$4,3),($1,$3,$4,3)',[tenant,a,b,item]);
    await login(manager);
    const batch=await row('select create_pick_batch($1,$2,$3) id',[location,[a,b],staff]);
    expect((await db.query('select quantity from order_reservations where order_id=any($1)',[[a,b]])).rows).toEqual([{quantity:3},{quantity:3}]);
    const tasks=(await db.query<{id:string;pick_order_id:string;pick_tote_code:string}>(
      'select id,pick_order_id,pick_tote_code from scan_tasks where pick_batch_id=$1',[batch])).rows;
    await login(staff);
    const complete='select complete_scan_task($1,$2,null,$3,null,$4)';
    const evidence=(qty:number,tote:string)=>JSON.stringify(['BATCH-BIN','BATCH-1',String(qty),tote].map(value=>({value})));
    for(const task of tasks) {
      await db.query('select start_scan_task($1)',[task.id]);
      const qty=task.pick_order_id===a?3:2;
      await expect(db.query(complete,[task.id,qty,'BATCH-BIN',evidence(qty,'WRONG-TOTE')])).rejects.toThrow('assigned bin, SKU, quantity, and tote');
      await db.query(complete,[task.id,qty,'BATCH-BIN',evidence(qty,task.pick_tote_code)]);
    }
    await login(manager);
    const post='select ship_inventory($1,$2) result';
    await expect(db.query(post,['99999999-0000-4000-8000-000000000031',JSON.stringify({order_id:b})])).rejects.toThrow('short pick');
    await db.query(post,['99999999-0000-4000-8000-000000000032',JSON.stringify({order_id:a})]);
    expect((await db.query('select quantity_on_hand from lots where id=$1',[lot])).rows).toEqual([{quantity_on_hand:5}]);
    expect((await db.query("select title from warehouse_followups where source_id=$1",[b])).rows).toEqual([{title:'Resolve short batch pick'}]);
    await db.query('select cancel_pick_batch($1)',[batch]);
    expect((await db.query('select quantity from order_reservations where order_id=$1',[b])).rows).toEqual([]);
  });
});

describe('Shopify warehouse stock preview', () => {
  it('counts split bin stock once, excludes expired stock and keeps company-wide demand separate', async () => {
    await owner();
    async function createRow(sql: string, values: unknown[]) {
      return (await db.query<{ id: string }>(sql, values)).rows[0].id;
    }
    const item = await createRow("insert into products(tenant_id,name,sku) values($1,'Preview item','STOCK-PREVIEW') returning id", [tenant]);
    const west = await createRow("insert into locations(tenant_id,name,code) values($1,'Preview West','PREVIEW-W') returning id", [tenant]);
    const east = await createRow("insert into locations(tenant_id,name,code) values($1,'Preview East','PREVIEW-E') returning id", [tenant]);
    const bin = await createRow("insert into bins(tenant_id,location_id,bin_code) values($1,$2,'PREVIEW-BIN') returning id", [tenant, east]);
    const lot = await createRow("insert into lots(tenant_id,product_id,location_id,lot_number,quantity_on_hand) values($1,$2,$3,'PREVIEW-LOT',10) returning id", [tenant, item, west]);
    await db.query("insert into lots(tenant_id,product_id,location_id,lot_number,quantity_on_hand,expiration_date) values($1,$2,$3,'PREVIEW-EXPIRED',20,current_date-1)", [tenant, item, east]);
    await db.query("insert into bin_inventory(tenant_id,bin_id,product_id,lot_id,quantity) values($1,$2,$3,$4,4)", [tenant, bin, item, lot]);
    const order = await createRow("insert into sales_orders(tenant_id,customer_id,order_number,status) values($1,$2,'PREVIEW-ORDER','confirmed') returning id", [tenant, customer]);
    await db.query("insert into sales_order_lines(tenant_id,order_id,product_id,quantity_ordered,unit_price) values($1,$2,$3,3,5)", [tenant, order, item]);
    const query = 'select warehouse_id, eligible_units::int, allocated_demand::int, unallocated_demand::int from shopify_warehouse_stock_preview($1,$2)';
    await login(other);
    await expect(db.query(query, [tenant, item])).rejects.toThrow('permission denied');
    await owner();
    await db.exec('set role service_role');
    const { rows } = await db.query(query, [tenant, item]);
    expect(rows).toEqual(expect.arrayContaining([
      { warehouse_id: west, eligible_units: 6, allocated_demand: 0, unallocated_demand: 3 },
      { warehouse_id: east, eligible_units: 4, allocated_demand: 0, unallocated_demand: 3 },
    ]));
    await owner();
    const batch = await createRow('insert into pick_batches(tenant_id,location_id,assigned_to,created_by) values($1,$2,$3,$4) returning id', [tenant, east, staff, admin]);
    await db.query(`insert into scan_tasks(tenant_id,task_type,status,title,location_id,product_id,requested_quantity,pick_batch_id,pick_order_id,pick_tote_code)
      values($1,'pick','assigned','Preview test',$2,$3,3,$4,$5,'TOTE-PREVIEW')`, [tenant, east, item, batch, order]);
    await db.exec('set role service_role');
    expect((await db.query(query, [tenant, item])).rows).toEqual(expect.arrayContaining([
      { warehouse_id: west, eligible_units: 6, allocated_demand: 0, unallocated_demand: 0 },
      { warehouse_id: east, eligible_units: 4, allocated_demand: 3, unallocated_demand: 0 },
    ]));
    const destination = 'gid://shopify/Location/95';
    const quantityQuery = 'select shopify_stock_quantity_for_mapping($1,$2,$3,$4) as quantity';
    await db.query("select map_shopify_variant($1,$2,'gid://shopify/ProductVariant/95','gid://shopify/InventoryItem/95')", [tenant, item]);
    await db.query('select configure_shopify_stock_source($1,$2,$3,null,true)', [tenant, item, destination]);
    expect((await db.query(quantityQuery, [tenant, item, destination, null])).rows).toEqual([{ quantity: 7 }]);
    await db.query('select configure_shopify_stock_source($1,$2,$3,$4,true)', [tenant, item, destination, east]);
    expect((await db.query(quantityQuery, [tenant, item, destination, east])).rows).toEqual([{ quantity: 1 }]);
    expect((await db.query(quantityQuery, [tenant, item, destination, null])).rows).toEqual([{ quantity: null }]);
    const revisionQuery = "select revision from integration_jobs where tenant_id=$1 and payload->>'kind'='inventory' and payload->>'product_id'=$2";
    const { rows: [queued] } = await db.query<{ revision: number }>(revisionQuery, [tenant, item]);
    await owner();
    await db.query("update bins set is_active=false where id=$1", [bin]);
    await db.exec('set role service_role');
    expect((await db.query(revisionQuery, [tenant, item])).rows).toEqual([{ revision: queued.revision + 1 }]);
    expect((await db.query(quantityQuery, [tenant, item, destination, east])).rows).toEqual([{ quantity: 0 }]);
    await owner();
    const foreign = await createRow("insert into locations(tenant_id,name,code) values($1,'Other preview warehouse','FOREIGN-W') returning id", [tenantB]);
    await db.exec('set role service_role');
    await expect(db.query('select configure_shopify_stock_source($1,$2,$3,$4,true)', [tenant, item, destination, foreign])).rejects.toThrow('Choose an active warehouse');
    await db.query('select configure_shopify_stock_source($1,$2,$3,$4,false)', [tenant, item, destination, east]);
    expect((await db.query(quantityQuery, [tenant, item, destination, east])).rows).toEqual([{ quantity: null }]);
    await owner();
  });
});

describe('product stock policies', () => {
  it.each([
    ['FIFO', 'EARLY'],
    ['FEFO', 'EXPIRING'],
    ['LIFO', 'NEWEST'],
  ])('selects the correct outbound lot for %s', async (rotation, expected) => {
    await owner();
    const { rows: [item] } = await db.query<{ id: string }>(
      'insert into products(tenant_id,name,sku,stock_rotation) values($1,$2,$2,$3) returning id',
      [tenant, `ROTATE-${rotation}`, rotation],
    );
    await db.query(`insert into lots(tenant_id,product_id,lot_number,quantity_on_hand,received_date,expiration_date)
      values ($1,$2,'EARLY',1,current_date-3,current_date+20),
             ($1,$2,'EXPIRING',1,current_date-2,current_date+10),
             ($1,$2,'NEWEST',1,current_date-1,current_date+30),
             ($1,$2,'EXPIRED',1,current_date,current_date-1)`, [tenant, item.id]);
    await expect(db.query('update products set par_level_min=10, par_level_max=5 where id=$1', [item.id]))
      .rejects.toThrow('products_valid_stock_levels');

    await login(admin);
    const { rows: [sale] } = await db.query<{ result: { shipment_id: string } }>(
      'select ship_inventory(gen_random_uuid(),$1::jsonb) as result',
      [JSON.stringify({ customer_id: customer, lines: [{ product_id: item.id, quantity: 1, unit_price: 1 }] })],
    );
    expect((await db.query('select l.lot_number from shipment_lines sl join lots l on l.id=sl.lot_id where sl.shipment_id=$1', [sale.result.shipment_id])).rows)
      .toEqual([{ lot_number: expected }]);
  });
});

describe('warehouse coverage count plan', () => {
  it('schedules a fixed scope, blocks stale counts, and posts bin variances with reasons', async () => {
    await owner();
    async function createRow(sql: string, values: unknown[]) {
      return (await db.query<{ id: string }>(sql, values)).rows[0].id;
    }
    const warehouse = await createRow("insert into locations(tenant_id,name,code) values($1,'Coverage warehouse','COVERAGE') returning id", [tenant]);
    const item = await createRow("insert into products(tenant_id,name,sku) values($1,'Coverage product','COVERAGE-ITEM') returning id", [tenant]);
    const lot = await createRow("insert into lots(tenant_id,product_id,location_id,lot_number,quantity_on_hand) values($1,$2,$3,'COVERAGE-LOT',13) returning id", [tenant,item,warehouse]);
    const a = await createRow("insert into bins(tenant_id,location_id,bin_code) values($1,$2,'COVERAGE-A') returning id", [tenant,warehouse]);
    const b = await createRow("insert into bins(tenant_id,location_id,bin_code) values($1,$2,'COVERAGE-B') returning id", [tenant,warehouse]);
    await db.query('insert into bin_inventory(tenant_id,product_id,lot_id,bin_id,quantity) values($1,$2,$3,$4,6),($1,$2,$3,$5,7)',[tenant,item,lot,a,b]);

    await login(other);
    await expect(db.query('select create_cycle_count_plan($1,current_date,current_date+1)', [warehouse])).rejects.toThrow('Active warehouse not found');
    await login(manager);
    const plan = await createRow('select create_cycle_count_plan($1,current_date,current_date+1) as id',[warehouse]);
    const progress = 'select approved::int,total::int,due_today::int,per_day::int from cycle_count_plan_progress() where id=$1';
    expect((await db.query(progress,[plan])).rows).toEqual([{approved:0,total:2,due_today:1,per_day:1}]);
    await expect(db.query('select create_cycle_count_plan($1,current_date,current_date+1)',[warehouse])).rejects.toThrow('open count documents');
    const doc = await createRow('select id from cycle_counts where plan_id=$1 and planned_date=current_date',[plan]);
    await expect(db.query('update cycle_counts set status=\'approved\' where id=$1',[doc])).rejects.toThrow('approval');
    expect((await db.query('select assign_cycle_count_scanner($1,$2) as assigned',[doc,staff])).rows).toEqual([{assigned:1}]);
    expect((await db.query('select assign_cycle_count_scanner($1,$2) as assigned',[doc,staff])).rows).toEqual([{assigned:0}]);
    const task = await createRow("select t.id from scan_tasks t join cycle_count_lines l on l.id=t.cycle_count_line_id where l.count_id=$1",[doc]);
    await login(staff);
    await db.query('select start_scan_task($1)',[task]);
    const submit = 'select submit_scanner_cycle_count($1,$2,$3,$4,$5)';
    await expect(db.query(submit,[task,'COVERAGE-A','COVERAGE-ITEM','WRONG-LOT',5])).rejects.toThrow('Scan the assigned');
    await db.query(submit,[task,'COVERAGE-A','COVERAGE-ITEM','COVERAGE-LOT',5]);
    await login(manager);
    expect((await db.query('select counted_by,counted_quantity from cycle_count_lines where count_id=$1',[doc])).rows)
      .toEqual([{counted_by:staff,counted_quantity:5}]);
    await db.query("update cycle_count_lines set reason_code='damaged' where count_id=$1",[doc]);
    await db.query("update cycle_counts set status='pending_review' where id=$1",[doc]);
    await owner();
    await db.query('update bin_inventory set quantity=4 where bin_id=$1',[a]);
    await db.query('update lots set quantity_on_hand=11 where id=$1',[lot]);
    await login(manager);
    await expect(db.query('select post_cycle_count($1)',[doc])).rejects.toThrow('Bin inventory moved');
    await db.query('select refresh_cycle_count_document($1)',[doc]);
    expect((await db.query('select counted_quantity,system_quantity from cycle_count_lines where count_id=$1',[doc])).rows).toEqual([{counted_quantity:null,system_quantity:4}]);
    await db.query("update cycle_count_lines set counted_quantity=3,reason_code='damaged' where count_id=$1",[doc]);
    await db.query("update cycle_counts set status='pending_review' where id=$1",[doc]);
    await db.query('select post_cycle_count($1)',[doc]);
    await db.query('select post_cycle_count($1)',[doc]);
    expect((await db.query(progress,[plan])).rows).toEqual([{approved:1,total:2,due_today:0,per_day:1}]);
    expect((await db.query('select quantity from bin_inventory where bin_id=$1',[a])).rows).toEqual([{quantity:3}]);
    expect((await db.query('select quantity_on_hand from lots where id=$1',[lot])).rows).toEqual([{quantity_on_hand:10}]);
    expect((await db.query("select reason from stock_movements where lot_id=$1 and movement_type='adjust'",[lot])).rows).toEqual([{reason:'Cycle count: damaged'}]);
  });
});

describe('recurring counts and ABC recommendations', () => {
  it('preserves locked classes and generates only eligible warehouse lots', async () => {
    await owner();
    async function id(sql: string, values: unknown[]) {
      return (await db.query<{ id: string }>(sql, values)).rows[0].id;
    }
    const warehouse = await id("insert into locations(tenant_id,name,code) values($1,'Recurring warehouse','RECURRING') returning id", [tenant]);
    const locked = await id("insert into products(tenant_id,name,sku,cycle_count_class,cycle_count_class_locked) values($1,'Locked count item','REC-LOCK','B',true) returning id", [tenant]);
    const unlocked = await id("insert into products(tenant_id,name,sku) values($1,'Unclassified count item','REC-FREE') returning id", [tenant]);
    await db.query("insert into lots(tenant_id,product_id,location_id,lot_number,quantity_on_hand,received_date) values($1,$2,$3,'DUE',8,current_date-10),($1,$4,$3,'NEW',3,current_date)", [tenant,locked,warehouse,unlocked]);
    await login(admin);
    await db.query("select save_cycle_count_rule('B',12,10,1,4), save_cycle_count_rule('D',1,365,0,4)");
    const { rows } = await db.query<{ product_id: string; current_class: string; locked: boolean }>(
      "select product_id,current_class,locked from analyze_cycle_count_abc(current_date,current_date,'consumption',true)",
    );
    expect(rows.find(row=>row.product_id===locked)).toMatchObject({current_class:'B',locked:true});
    expect(rows.find(row=>row.product_id===unlocked)).toMatchObject({current_class:'D',locked:false});
    const plan = await id('select generate_due_cycle_counts($1) as id', [warehouse]);
    expect(plan).toBeTruthy();
    expect((await db.query('select l.product_id from cycle_counts c join cycle_count_lines l on l.count_id=c.id where c.plan_id=$1',[plan])).rows).toEqual([{product_id:locked}]);
    expect((await db.query('select generate_due_cycle_counts($1) as id',[warehouse])).rows).toEqual([{id:null}]);
  });
});

describe('advance shipment notices', () => {
  it('matches notices to PO lines and posts a partial delivery only once', async () => {
    await owner();
    async function id(sql: string, values: unknown[]) {
      return (await db.query<{ id: string }>(sql, values)).rows[0].id;
    }
    const location = await id("insert into locations(tenant_id,name,code) values($1,'ASN Receiving','ASN-RECEIVE') returning id", [tenant]);
    const supplier = await id("insert into suppliers(tenant_id,name) values($1,'ASN Supplier') returning id", [tenant]);
    const po = await id("insert into purchase_orders(tenant_id,po_number,supplier_id,status) values($1,'PO-ASN',$2,'sent') returning id", [tenant,supplier]);
    const line = await id("insert into po_lines(tenant_id,po_id,product_id,quantity_ordered,unit_cost) values($1,$2,$3,10,2) returning id", [tenant,po,product]);
    await login(other);
    const create = "select create_inbound_notice($1,$2,current_date,null,$3::jsonb) as id";
    const expected = JSON.stringify([{po_line_id:line,quantity:7}]);
    await expect(db.query(create,[po,'foreign',expected])).rejects.toThrow('Open purchase order not found');
    await login(manager);
    const notice = await id(create,[po,'asn-12',expected]);
    await expect(db.query(create,[po,'asn-13',expected])).rejects.toThrow('available to schedule');
    const receive = 'select receive_inbound_notice($1,$2,$3,$4,$5::jsonb) as receipt';
    const request = 'fed10000-0000-4000-8000-000000000001';
    const receipt = (quantity: number) => JSON.stringify([{po_line_id:line,quantity_to_receive:quantity,damaged_quantity:1,lot_number:'ASN-LOT'}]);
    await expect(db.query(receive,[request,notice,po,location,receipt(7)])).rejects.toThrow('Receipt exceeds');
    const first = await db.query(receive,[request,notice,po,location,receipt(4)]);
    expect((await db.query(receive,[request,notice,po,location,receipt(4)])).rows).toEqual(first.rows);
    expect((await db.query('select delivered_quantity from inbound_notice_lines where notice_id=$1',[notice])).rows).toEqual([{delivered_quantity:5}]);
    expect((await db.query('select quantity_received from po_lines where id=$1',[line])).rows).toEqual([{quantity_received:5}]);
    expect((await db.query("select quantity_on_hand from lots where lot_number='ASN-LOT'")).rows).toEqual([{quantity_on_hand:4}]);
    await db.query('select cancel_inbound_notice($1)',[notice]);
    expect(await id(create,[po,'asn-replacement',JSON.stringify([{po_line_id:line,quantity:5}])])).toBeTruthy();
  });
});

describe('supplier PO confirmations', () => {
  it('isolates buyer history, revokes replaced links and records a reply without touching stock', async () => {
    await owner();
    async function id(sql: string, values: unknown[]) {
      return (await db.query<{ id: string }>(sql, values)).rows[0].id;
    }
    const supplier = await id("insert into suppliers(tenant_id,name) values($1,'Confirmation Supplier') returning id",[tenant]);
    const po = await id("insert into purchase_orders(tenant_id,po_number,supplier_id,status) values($1,'PO-CONFIRM',$2,'sent') returning id",[tenant,supplier]);
    const line = await id('insert into po_lines(tenant_id,po_id,product_id,quantity_ordered,unit_cost) values($1,$2,$3,10,2) returning id',[tenant,po,product]);
    const first = '01'.repeat(32);
    const second = '02'.repeat(32);
    const openLink = 'select open_supplier_confirmation($1) as document';
    const submit = 'select submit_supplier_confirmation($1,$2::jsonb) as recorded';
    const reply = (quantity: number) => JSON.stringify({name:'Supplier contact',note:'Balance next week',lines:[{id:line,quantity,delivery_date:'2027-06-10'}]});
    await login(manager);
    await db.query('select create_supplier_confirmation($1,$2)',[po,first]);
    await db.query('select create_supplier_confirmation($1,$2)',[po,second]);
    await expect(db.query(openLink,[second])).rejects.toThrow('permission denied');
    await login(other);
    expect((await db.query('select id from list_supplier_confirmations($1)',[po])).rows).toEqual([]);
    await owner();
    await db.exec('set role service_role');
    expect((await db.query(openLink,[first])).rows).toEqual([{document:null}]);
    expect((await db.query(openLink,[second])).rows[0]).toMatchObject({document:{order_number:'PO-CONFIRM',submitted:false,items:[{id:line,open_quantity:10}]}});
    await expect(db.query(submit,[second,reply(11)])).rejects.toThrow('confirmed quantities');
    expect((await db.query(submit,[second,reply(8)])).rows).toEqual([{recorded:true}]);
    expect((await db.query(submit,[second,reply(8)])).rows).toEqual([{recorded:true}]);
    expect((await db.query(submit,[second,reply(9)])).rows).toEqual([{recorded:false}]);
    const ship = "select submit_supplier_shipment_notice($1,$2,current_date,'TRACK-99',$3::jsonb) as id";
    const shipment = (quantity: number) => JSON.stringify([{po_line_id:line,quantity}]);
    await expect(db.query(ship,[second,'asn-99',shipment(9)])).rejects.toThrow('confirmed balance');
    const { rows: [shipmentRow] } = await db.query<{ id: string }>(ship,[second,'asn-99',shipment(5)]);
    expect(shipmentRow.id).toBeTruthy();
    expect((await db.query(ship,[second,'asn-99',shipment(5)])).rows).toEqual([shipmentRow]);
    expect((await db.query(openLink,[second])).rows[0]).toMatchObject({document:{submitted:true,shipment_items:[{id:line,available:3}]}});
    await expect(db.query(ship,[second,'asn-second',shipment(4)])).rejects.toThrow('confirmed balance');
    await login(manager);
    expect((await db.query('select reference from inbound_notices where po_id=$1',[po])).rows).toEqual([{reference:'ASN-99'}]);
    expect((await db.query('select quantity_received from po_lines where id=$1',[line])).rows).toEqual([{quantity_received:0}]);
    expect((await db.query('select reply from list_supplier_confirmations($1) where submitted_at is not null',[po])).rows)
      .toMatchObject([{reply:{name:'Supplier contact',lines:[{quantity:8}]}}]);
  });
});

describe('supplier scorecards', () => {
  it('separates usable fill, overdue balances, documented damage, and undocumented completion dates', async () => {
    await owner();
    async function id(sql: string, values: unknown[]) {
      return (await db.query<{ id: string }>(sql, values)).rows[0].id;
    }
    const supplier = await id("insert into suppliers(tenant_id,name) values($1,'Scorecard Supplier') returning id", [tenant]);
    const location = await id("insert into locations(tenant_id,name,code) values($1,'Scorecard Dock','SCORECARD') returning id", [tenant]);
    const createPO = "insert into purchase_orders(tenant_id,supplier_id,po_number,status,expected_date) values($1,$2,$3,$4,current_date+$5::integer) returning id";
    const onTime = await id(createPO, [tenant,supplier,'SCORE-ON-TIME','sent',1]);
    const overdue = await id(createPO, [tenant,supplier,'SCORE-OVERDUE','sent',-2]);
    const undated = await id(createPO, [tenant,supplier,'SCORE-LEGACY','received',-3]);
    const outside = await id(createPO, [tenant,supplier,'SCORE-OUTSIDE','sent',-99]);
    const createLine = "insert into po_lines(tenant_id,po_id,product_id,quantity_ordered,quantity_received,unit_cost) values($1,$2,$3,10,$4,2) returning id";
    const completeLine = await id(createLine, [tenant,onTime,product,0]);
    const partialLine = await id(createLine, [tenant,overdue,product,0]);
    await id(createLine, [tenant,undated,product,10]);
    await id(createLine, [tenant,outside,product,0]);
    await login(manager);
    const receive = 'select receive_purchase_order(gen_random_uuid(),$1,$2,$3::jsonb)';
    await db.query(receive,[onTime,location,JSON.stringify([{po_line_id:completeLine,quantity_to_receive:9,damaged_quantity:1,lot_number:'SCORE-FULL'}])]);
    await db.query(receive,[overdue,location,JSON.stringify([{po_line_id:partialLine,quantity_to_receive:4,damaged_quantity:1,confirmed_shortage:true,lot_number:'SCORE-PART'}])]);
    const report = `select po_count::int,ordered_units::int,delivered_units::int,damaged_units::int,usable_units::int,
      overdue_pos::int,overdue_units::int,timed_completions::int,on_time_completions::int,unknown_completions::int,
      shortage_reports::int, late_orders from supplier_scorecards(current_date-30,current_date+1) where supplier_id=$1`;
    expect((await db.query(report,[supplier])).rows).toEqual([{
      po_count:3,ordered_units:30,delivered_units:25,damaged_units:2,usable_units:23,
      overdue_pos:1,overdue_units:5,timed_completions:1,on_time_completions:1,unknown_completions:1,
      shortage_reports:1,late_orders:[expect.objectContaining({id:overdue,number:'SCORE-OVERDUE',open:5})],
    }]);
    await login(staff);
    await expect(db.query(report,[supplier])).rejects.toThrow('Manager required');
    await login(other);
    expect((await db.query(report,[supplier])).rows).toEqual([]);
  });
});

describe('warehouse operations comparison', () => {
  it('attributes split lots once and flags mismatched stock without leaking across tenants', async () => {
    await owner();
    async function id(sql: string, values: unknown[]) {
      return (await db.query<{ id: string }>(sql, values)).rows[0].id;
    }
    const west = await id("insert into locations(tenant_id,name,code) values($1,'Comparison West','COMP-W') returning id",[tenant]);
    const east = await id("insert into locations(tenant_id,name,code) values($1,'Comparison East','COMP-E') returning id",[tenant]);
    const stocked = await id("insert into products(tenant_id,name,sku) values($1,'Comparison Item','COMPARED') returning id",[tenant]);
    const easternBin = await id("insert into bins(tenant_id,location_id,bin_code) values($1,$2,'COMP-BIN') returning id",[tenant,east]);
    const insertLot = "insert into lots(tenant_id,product_id,location_id,lot_number,quantity_on_hand,cost_at_receipt) values($1,$2,$3,$4,$5,2) returning id";
    const split = await id(insertLot,[tenant,stocked,west,'COMP-SPLIT',10]);
    const inconsistent = await id(insertLot,[tenant,stocked,west,'COMP-REVIEW',3]);
    await db.query('insert into bin_inventory(tenant_id,product_id,lot_id,bin_id,quantity) values($1,$2,$3,$5,4),($1,$2,$4,$5,5)',[tenant,stocked,split,inconsistent,easternBin]);
    await db.query("insert into scan_tasks(tenant_id,location_id,title,task_type,status) values($1,$2,'Compare pick','pick','assigned')",[tenant,east]);
    await db.query("insert into cycle_counts(tenant_id,location_id,count_number,planned_date,status) values($1,$2,'COMP-COUNT',current_date-3,'planned')",[tenant,west]);
    const report = "select warehouse_id,stock_units::int,stock_value::int,unavailable_units::int,open_picks::int,overdue_counts::int from warehouse_operations_comparison()";
    await login(manager);
    expect((await db.query(report)).rows).toEqual(expect.arrayContaining([
      {warehouse_id:west,stock_units:6,stock_value:12,unavailable_units:0,open_picks:0,overdue_counts:1},
      {warehouse_id:east,stock_units:4,stock_value:8,unavailable_units:0,open_picks:1,overdue_counts:0},
    ]));
    expect((await db.query(report+" where warehouse_id is null")).rows[0]).toMatchObject({warehouse_id:null});
    const needsReview = "select stock_units::int as units from warehouse_operations_comparison() where warehouse_id is null";
    expect((await db.query<{units:number}>(needsReview)).rows[0].units).toBeGreaterThanOrEqual(3);
    await login(other);
    expect((await db.query(report+" where warehouse_id in ($1,$2)",[west,east])).rows).toEqual([]);
    await login(staff);
    await expect(db.query(report)).rejects.toThrow('Manager required');
  });
});

describe('delivery exception follow-ups', () => {
  it('surfaces order and carton exceptions only in their workspace and avoids duplicate follow-ups', async () => {
    await owner();
    async function id(sql: string, values: unknown[]) {
      return (await db.query<{ id: string }>(sql, values)).rows[0].id;
    }
    const order = await id("insert into sales_orders(tenant_id,customer_id,order_number,status,delivery_status,tracking_number,tracking_updated_at) values($1,$2,'CARRIER-LATE','shipped','failure','ORDER-123',now()) returning id",[tenant,customer]);
    const shipment = await id("insert into shipments(tenant_id,order_id,customer_id,shipped_by) values($1,$2,$3,$4) returning id",[tenant,order,customer,manager]);
    const carton = await id("insert into shipment_cartons(tenant_id,shipment_id,carton_number,tracking_number,contents,delivery_status,tracking_updated_at) values($1,$2,'BOX-1','CARTON-123','[]','return_to_sender',now()) returning id",[tenant,shipment]);
    const queue = "select source_id,source_kind,followup_id,total::int from delivery_exception_queue('return_to_sender') where source_id=$1";
    const followup = 'select create_delivery_exception_followup($1,$2,$3) as id';
    await login(manager);
    expect((await db.query(queue,[carton])).rows).toEqual([{source_id:carton,source_kind:'carton',followup_id:null,total:1}]);
    const checkOrder = "select source_kind from delivery_exception_queue('failure') where source_id=$1";
    expect((await db.query(checkOrder,[order])).rows).toEqual([{source_kind:'order'}]);
    const created = await id(followup,['carton',carton,'return_to_sender']);
    expect(await id(followup,['carton',carton,'return_to_sender'])).toBe(created);
    expect((await db.query(queue,[carton])).rows).toEqual([{source_id:carton,source_kind:'carton',followup_id:created,total:1}]);
    await expect(db.query(followup,['carton',carton,'failure'])).rejects.toThrow('has changed');
    await login(other);
    expect((await db.query(queue,[carton])).rows).toEqual([]);
    await expect(db.query(followup,['carton',carton,'return_to_sender'])).rejects.toThrow('has changed');
  });
});

describe('scheduled analytics digests', () => {
  it('queues one private in-app snapshot per opted-in manager without scheduling email', async () => {
    await login(manager);
    await db.query("select set_analytics_digest('daily')");
    await expect(db.query('select queue_analytics_digests()')).rejects.toThrow('permission denied');
    await owner();
    await db.exec('set role service_role');
    expect((await db.query('select queue_analytics_digests() as queued')).rows).toEqual([{queued:1}]);
    expect((await db.query('select queue_analytics_digests() as queued')).rows).toEqual([{queued:0}]);
    await owner();
    expect((await db.query("select user_id,is_email_sent from notifications where tenant_id=$1 and entity_type='analytics_digest'",[tenant])).rows)
      .toEqual([{user_id:manager,is_email_sent:true}]);
    await login(admin);
    expect((await db.query('select user_id from analytics_digest_history')).rows).toEqual([]);
    await login(other);
    expect((await db.query('select user_id from analytics_digest_history')).rows).toEqual([]);
    await login(manager);
    expect((await db.query('select user_id from analytics_digest_history')).rows).toEqual([{user_id:manager}]);
    await db.query('select set_analytics_digest(null)');
    expect((await db.query('select cadence from analytics_digest_preferences')).rows).toEqual([]);
  });
});

describe('Invexiqs Suite add-ons', () => {
  const products = ['purchasing', 'analytics', 'commerce', 'pos', 'shipping', 'manufacturing'];
  let source: string, remote: string, localStock: string, remoteStock: string, register: string, shift: string;
  const supplierIdentity = '10000000-0000-4000-8000-000000000031';

  beforeAll(async () => {
    await owner();
    await db.query("update tenant_billing set status='active',plan='enterprise',stripe_customer_id='cus_addons' where tenant_id=$1", [tenant]);
    await db.query(`insert into suite_subscriptions(tenant_id,product,status,stripe_price_id,current_period_end)
      select $1,p,'active','price_direct_fixture',now()+interval '1 month' from unnest($2::text[]) p`, [tenant, products]);
    const stores = await db.query<{ id: string; code: string }>(
      "insert into locations(tenant_id,name,code) values($1,'Retail Store','POS-LOCAL'),($1,'Other Retail Store','POS-REMOTE') returning id,code", [tenant]);
    source = stores.rows.find(row => row.code === 'POS-LOCAL')!.id;
    remote = stores.rows.find(row => row.code === 'POS-REMOTE')!.id;
    const stock = await db.query<{ id: string; lot_number: string }>(`insert into lots(tenant_id,product_id,location_id,lot_number,quantity_on_hand,cost_at_receipt)
      values($1,$2,$3,'POS-LOCAL-STOCK',5,3),($1,$2,$4,'POS-REMOTE-STOCK',20,3) returning id,lot_number`, [tenant, product, source, remote]);
    localStock = stock.rows.find(row => row.lot_number === 'POS-LOCAL-STOCK')!.id;
    remoteStock = stock.rows.find(row => row.lot_number === 'POS-REMOTE-STOCK')!.id;
  });

  it('keeps entitlements tenant-scoped and honors cancellation and subscription expiry', async () => {
    await login(admin);
    expect((await db.query('select product,enabled from list_suite_subscriptions()')).rows).toHaveLength(6);
    await expect(db.query("update suite_subscriptions set status='active'")).rejects.toThrow();
    await login(other);
    expect((await db.query("select suite_has_access('purchasing') enabled")).rows[0]).toEqual({ enabled: false });
    await login(staff);
    expect((await db.query("select suite_has_access('purchasing') enabled")).rows[0]).toEqual({ enabled: false });
    await owner();
    await db.query("update suite_subscriptions set status='canceled' where tenant_id=$1 and product='shipping'", [tenant]);
    const reserved = (await db.query<{ checkout: { id: string } }>(
      "select reserve_suite_checkout($1,'shipping','price_new') checkout", [tenant])).rows[0].checkout;
    const repeated = (await db.query<{ checkout: { id: string } }>(
      "select reserve_suite_checkout($1,'shipping','price_new') checkout", [tenant])).rows[0].checkout;
    expect(repeated.id).toBe(reserved.id);
    const apply = `select apply_suite_subscription($1,'shipping',$2,$3,'sub_shipping',$4,$5,now()+interval '30 days',$6) applied`;
    expect((await db.query(apply, [tenant, reserved.id, 'cus_other', 'price_new', 'active', 20])).rows[0]).toEqual({ applied: false });
    expect((await db.query(apply, [tenant, reserved.id, 'cus_addons', 'price_new', 'active', 20])).rows[0]).toEqual({ applied: true });
    expect((await db.query(apply, [tenant, reserved.id, 'cus_addons', 'price_new', 'canceled', 30])).rows[0]).toEqual({ applied: true });
    expect((await db.query(apply, [tenant, reserved.id, 'cus_addons', 'price_new', 'active', 20])).rows[0]).toEqual({ applied: false });
    await login(manager);
    expect((await db.query("select suite_has_access('shipping') enabled")).rows[0]).toEqual({ enabled: false });
    await owner();
    await db.query("update suite_subscriptions set status='active' where tenant_id=$1 and product='shipping'", [tenant]);
  });

  it('enforces approval thresholds, locks the approved terms and isolates supplier history', async () => {
    await owner();
    const suppliers = await db.query<{ id: string; email: string }>(
      "insert into suppliers(tenant_id,name,email) values($1,'Supplier A','supplier-addon@example.test'),($1,'Supplier B','private-addon@example.test') returning id,email", [tenant]);
    const supplier = suppliers.rows[0].id;
    await db.query('insert into auth.users(id,email) values($1,$2)', [supplierIdentity, suppliers.rows[0].email]);
    await db.query('insert into supplier_portal_memberships(auth_user_id,tenant_id,supplier_id) values($1,$2,$3)', [supplierIdentity, tenant, supplier]);
    await login(admin);
    await db.query('select set_purchase_approval_rules(25,true)');
    await login(manager);
    const lines = JSON.stringify([{ product_id: product, quantity_ordered: 2, unit_cost: 20 }]);
    const po = (await db.query<{ id: string }>("select save_purchase_order(null,'ADDON-PO',$1::jsonb,$2::jsonb,true) id",
      [JSON.stringify({ supplier_id: supplier }), lines])).rows[0].id;
    await expect(db.query("update purchase_orders set status='sent' where id=$1", [po])).rejects.toThrow('Approve this purchase order');
    await expect(db.query("update purchase_orders set status='approved' where id=$1", [po])).rejects.toThrow('different user');
    await expect(db.query('update po_lines set unit_cost=1 where po_id=$1', [po])).rejects.toThrow('lines are locked');
    await login(admin);
    const approving = await db.query("update purchase_orders set status='approved' where id=$1 returning approved_by,total_amount", [po]);
    expect(approving.rows[0]).toEqual({ approved_by: admin, total_amount: '40.0000' });
    await db.query("update purchase_orders set status='sent' where id=$1", [po]);
    await db.query("select save_purchase_order(null,'SUPPLIER-B-DRAFT',$1::jsonb,$2::jsonb,false)",
      [JSON.stringify({ supplier_id: suppliers.rows[1].id }), lines]);
    await login(supplierIdentity);
    const visible = await db.query("select po_number,status,lines from supplier_purchase_history()");
    expect(visible.rows[0]).toMatchObject({ po_number: 'ADDON-PO', status: 'sent', lines: [{ ordered: 2, received: 0, unit_cost: 20 }] });
    expect(visible.rows).toHaveLength(1);
    expect((await db.query("select id from purchase_orders where id=$1", [po])).rows).toHaveLength(0);
    await login(other);
    expect((await db.query("select * from supplier_purchase_history()")).rows).toHaveLength(0);
  });

  it('saves private analytics dashboards and queues one email and CSV snapshot per schedule', async () => {
    await owner();
    await db.query('delete from analytics_digest_history where tenant_id=$1 and user_id=$2', [tenant, manager]);
    await login(manager);
    const dash = await db.query<{ id: string }>(`insert into analytics_dashboards(tenant_id,user_id,name,metrics)
      values($1,$2,'Warehouse Watch',array['active_products','aging_orders']) returning id`, [tenant, manager]);
    expect((await db.query("select (suite_dashboard_metrics()->>'active_products')::int>0 loaded")).rows[0]).toEqual({ loaded: true });
    await db.query("select set_analytics_delivery('daily',true,true)");
    await login(admin);
    expect((await db.query('select id from analytics_dashboards where id=$1', [dash.rows[0].id])).rows).toHaveLength(0);
    await owner();
    await db.query('select queue_analytics_digests()');
    await db.query('select queue_analytics_digests()');
    expect((await db.query(`select h.csv_export,n.is_email_sent from analytics_digest_history h join notifications n on n.entity_id=h.export_id
      where h.tenant_id=$1 and h.user_id=$2 and h.report_date=current_date`, [tenant, manager])).rows).toEqual([{ csv_export: true, is_email_sent: false }]);
  });

  it('uses published products and negotiated prices at checkout, and imports a store order once', async () => {
    await owner();
    const buyer = '10000000-0000-4000-8000-000000000005';
    const buyerId = (await db.query<{ id: string }>("select id from customers where tenant_id=$1 and email='portal@example.test'", [tenant])).rows[0].id;
    await login(admin);
    await db.query("insert into commerce_storefronts(tenant_id,name,curated) values($1,'Wholesale Shop',true)", [tenant]);
    await db.query('insert into commerce_catalog_products values($1,$2)', [tenant, product]);
    await db.query('insert into commerce_volume_prices values($1,$2,$3,5,4.25)', [tenant, buyerId, product]);
    await login(buyer);
    const catalog = (await db.query<{ catalog: { name: string; products: object[] } }>("select portal_storefront($1,'SKU-1',0) catalog", [buyerId])).rows[0].catalog;
    expect(catalog).toMatchObject({ name: 'Wholesale Shop', products: [{ id: product, breaks: [{ quantity: 5, price: 4.25 }] }] });
    const ordered = (await db.query<{ order_id: string }>(
      "select portal_place_order(gen_random_uuid(),$1,$2::jsonb)->>'order_id' order_id",
      [buyerId, JSON.stringify([{ product_id: product, quantity: 3, unit_price: 0 }, { product_id: product, quantity: 2 }])])).rows[0].order_id;
    await owner();
    expect((await db.query('select quantity_ordered,unit_price from sales_order_lines where order_id=$1', [ordered])).rows)
      .toEqual([{ quantity_ordered: 5, unit_price: '4.2500' }]);
    const connection = (await db.query<{ id: string }>(
      "insert into woocommerce_connections(tenant_id,name,encrypted_secret) values($1,'Web Store','fixture') returning id", [tenant])).rows[0].id;
    const payload = { id: 22, currency: 'USD', name: 'New Customer', address: '101 Main Street', email: 'woo-addon@example.test',
      lines: [{ sku: 'NEEDS-MATCH', quantity: 2, total: 15 }] };
    const initial = await db.query("select import_woocommerce_order($1,$2::jsonb)->>'review' review", [connection, JSON.stringify(payload)]);
    expect(initial.rows[0]).toEqual({ review: 'Match every WooCommerce SKU to an active Invexiqs product' });
    expect((await db.query("select id from customers where email='woo-addon@example.test'")).rows).toHaveLength(0);
    await db.query("insert into products(tenant_id,name,sku) values($1,'Woo Product','NEEDS-MATCH')", [tenant]);
    await login(manager);
    const successful = await db.query("select retry_woocommerce_import($1,22)->>'order_id' order_id", [connection]);
    expect(successful.rows[0]).toMatchObject({ order_id: expect.any(String) });
    await owner();
    expect((await db.query("select import_woocommerce_order($1,$2::jsonb)->>'order_id' order_id", [connection, JSON.stringify(payload)])).rows)
      .toEqual(successful.rows);
    expect((await db.query("select payload from woocommerce_imports where connection_id=$1", [connection])).rows).toEqual([{ payload: {} }]);
  });

  it('posts cash at the selected store and reconciles the shift exactly once', async () => {
    register = crypto.randomUUID();
    await login(admin);
    await db.query("select save_pos_register($1,$2,'Front Register',true)", [register, source]);
    await login(manager);
    shift = (await db.query<{ id: string }>('select open_pos_shift($1,20) id', [register])).rows[0].id;
    const cart = JSON.stringify([{ lineType: 'product', productId: product, quantity: 2, unitPrice: 0 }]);
    const input = [shift, crypto.randomUUID(), cart, 'Counter Customer'];
    const paid = await db.query("select post_register_cash_sale($1,$2,$3::jsonb,$4,0,20) receipt", input);
    expect(paid.rows[0]).toMatchObject({ receipt: { total: 14, change: 6, payment: 'cash' } });
    expect((await db.query("select post_register_cash_sale($1,$2,$3::jsonb,$4,0,20) receipt", input)).rows).toEqual(paid.rows);
    expect((await db.query('select quantity_on_hand from lots where id=$1', [localStock])).rows).toEqual([{ quantity_on_hand: 3 }]);
    expect((await db.query('select quantity_on_hand from lots where id=$1', [remoteStock])).rows).toEqual([{ quantity_on_hand: 20 }]);
    await expect(db.query('select post_register_cash_sale($1,gen_random_uuid(),$2::jsonb,null,0,50)',
      [shift, JSON.stringify([{ lineType: 'product', productId: product, quantity: 4 }])])).rejects.toThrow('Insufficient available stock');
    const close = await db.query("select close_pos_shift($1,33,'Counted') closeout", [shift]);
    expect(close.rows[0]).toMatchObject({ closeout: { expected_cash: 34, counted_cash: 33, variance: -1 } });
  });

  it('posts a verified Terminal payment exactly once and excludes cards from the cash drawer', async () => {
    await owner();
    await db.query("select configure_pos_terminal($1,$2,'tmr_fixture','encrypted-fixture',false)", [tenant, register]);
    await login(manager);
    const cardShift = (await db.query<{ id: string }>('select open_pos_shift($1,10) id', [register])).rows[0].id;
    const attempt = crypto.randomUUID();
    const cart = JSON.stringify([{ lineType: 'product', productId: product, quantity: 1, unitPrice: 0 }]);
    await db.query('select begin_pos_card_attempt($1,$2,$3::jsonb,null,0)', [cardShift, attempt, cart]);
    await expect(db.query("select record_pos_card_state($1,$2,'pi_fixture','paid')", [tenant, attempt])).rejects.toThrow();
    await expect(db.query('select close_pos_shift($1,10,null)', [cardShift])).rejects.toThrow('Resolve pending card payments');
    expect((await db.query('select complete_pos_card_sale($1) result', [attempt])).rows[0]).toEqual({ result: { status: 'pending' } });
    await owner();
    await db.query("select record_pos_card_state($1,$2,'pi_fixture','paid')", [tenant, attempt]);
    await login(manager);
    const posted = await db.query('select complete_pos_card_sale($1) result', [attempt]);
    expect(posted.rows[0]).toMatchObject({ result: { status: 'posted', receipt: { total: 7, payment: 'card' } } });
    expect((await db.query('select complete_pos_card_sale($1) result', [attempt])).rows).toEqual(posted.rows);
    expect((await db.query('select close_pos_shift($1,10,null) closeout', [cardShift])).rows[0])
      .toMatchObject({ closeout: { expected_cash: 10, variance: 0 } });
  });

  it('holds a paid card sale for review if store stock disappears before posting and allows a verified refund', async () => {
    await login(manager);
    const cardShift = (await db.query<{ id: string }>('select open_pos_shift($1,0) id', [register])).rows[0].id;
    const attempt = crypto.randomUUID();
    const cart = JSON.stringify([{ lineType: 'product', productId: product, quantity: 2 }]);
    await db.query('select begin_pos_card_attempt($1,$2,$3::jsonb,null,0)', [cardShift, attempt, cart]);
    await owner();
    await db.query('update lots set quantity_on_hand=0 where id=$1', [localStock]);
    await db.query("select record_pos_card_state($1,$2,'pi_review','paid')", [tenant, attempt]);
    await login(manager);
    expect((await db.query('select complete_pos_card_sale($1) result', [attempt])).rows[0]).toMatchObject({ result: { status: 'paid_review' } });
    expect((await db.query('select id from pos_sales where request_id=$1', [attempt])).rows).toHaveLength(0);
    await owner();
    expect((await db.query('select claim_pos_refund($1,$2) intent', [tenant, attempt])).rows[0]).toEqual({ intent: 'pi_review' });
    await db.query("select record_pos_refund($1,$2,'re_review',true)", [tenant, attempt]);
    await login(manager);
    expect((await db.query('select complete_pos_card_sale($1) result', [attempt])).rows).toEqual([{ result: { status: 'refunded' } }]);
    await db.query('select close_pos_shift($1,0,null)', [cardShift]);
  });

  it('keeps freight shipment assignments exclusive and records dispatch transitions', async () => {
    await owner();
    const shipment = (await db.query<{ id: string }>(`with so as (
      insert into sales_orders(tenant_id,customer_id,order_number,status) values($1,$2,'FREIGHT-ADDON','shipped') returning id)
      insert into shipments(tenant_id,order_id,customer_id) select $1,id,$2 from so returning id`, [tenant, customer])).rows[0].id;
    await login(manager);
    const load = crypto.randomUUID();
    const details = JSON.stringify({ location_id: source, destination: 'Buyer Dock', carrier: 'Freight Company', equipment: 'ltl', planned_pickup: '2027-06-01T12:00:00Z' });
    await db.query('select save_freight_load($1,$2::jsonb,$3::uuid[])', [load, details, [shipment]]);
    await expect(db.query('select save_freight_load(gen_random_uuid(),$1::jsonb,$2::uuid[])', [details, [shipment]])).rejects.toThrow('assigned to another');
    await expect(db.query("select update_freight_load($1,'deliver')", [load])).rejects.toThrow('Invalid freight load transition');
    await db.query("select update_freight_load($1,'dispatch','BOL-001')", [load]);
    await db.query("select update_freight_load($1,'deliver')", [load]);
    expect((await db.query('select status,tracking_reference from freight_loads where id=$1', [load])).rows[0])
      .toEqual({ status: 'delivered', tracking_reference: 'BOL-001' });
  });

  it('plans freight before shipment and attaches the posted shipment during dispatch', async () => {
    await owner();
    const order = (await db.query<{ id: string }>("insert into sales_orders(tenant_id,customer_id,order_number,status) values($1,$2,'FREIGHT-OPEN','confirmed') returning id",
      [tenant, customer])).rows[0].id;
    await login(manager);
    const load = crypto.randomUUID();
    const details = JSON.stringify({ location_id: source, destination: 'Buyer Dock', carrier: 'Freight Company', equipment: 'ltl', planned_pickup: '2027-06-02T12:00:00Z' });
    await db.query("select save_freight_load($1,$2::jsonb,'{}'::uuid[],$3::uuid[])", [load, details, [order]]);
    await expect(db.query("select update_freight_load($1,'dispatch','BOL-002')", [load])).rejects.toThrow('Post a shipment for each planned order');
    await owner();
    const shipment = (await db.query<{ id: string }>('insert into shipments(tenant_id,order_id,customer_id) values($1,$2,$3) returning id',
      [tenant, order, customer])).rows[0].id;
    await login(manager);
    await db.query("select update_freight_load($1,'dispatch','BOL-002')", [load]);
    expect((await db.query('select shipment_id from freight_load_shipments where load_id=$1', [load])).rows).toEqual([{ shipment_id: shipment }]);
  });

  it('plans component demand and capitalizes the actual material, labor, and overhead cost once', async () => {
    await owner();
    const skus = await db.query<{ id: string; sku: string }>(
      "insert into products(tenant_id,name,sku) values($1,'Factory Part','FACT-PART'),($1,'Factory Output','FACT-OUT') returning id,sku", [tenant]);
    const part = skus.rows[0].id;
    const output = skus.rows[1].id;
    const kit = (await db.query<{ id: string }>("insert into kits(tenant_id,product_id,name) values($1,$2,'Factory BOM') returning id", [tenant, output])).rows[0].id;
    await db.query('insert into kit_components(tenant_id,kit_id,component_product_id,quantity) values($1,$2,$3,2)', [tenant, kit, part]);
    await db.query("insert into lots(tenant_id,product_id,lot_number,quantity_on_hand,cost_at_receipt) values($1,$2,'FACT-PART-LOT',10,3)", [tenant, part]);
    await login(manager);
    const job = crypto.randomUUID();
    await db.query("select create_production_job($1,$2,2,current_date,'Shop floor')", [job, kit]);
    expect((await db.query('select required,available,shortage from production_material_plan() where product_id=$1', [part])).rows)
      .toEqual([{ required: 4, available: 10, shortage: 0 }]);
    await db.query("select update_production_job($1,'start')", [job]);
    const complete = await db.query("select update_production_job($1,'complete',2,4) job", [job]);
    expect(complete.rows[0]).toMatchObject({ job: { status: 'completed', material_cost: 12, labor_cost: 2, overhead_cost: 4 } });
    expect((await db.query("select update_production_job($1,'complete',2,4) job", [job])).rows).toEqual(complete.rows);
    expect((await db.query('select quantity_on_hand,cost_at_receipt from lots where product_id=$1', [output])).rows)
      .toEqual([{ quantity_on_hand: 2, cost_at_receipt: '9.0000' }]);
  });
});

describe('public warehouse demo sessions', () => {
  it('provisions populated workspaces that visitors can change independently and that expire cleanly', async () => {
    const visitorA = '10000000-0000-4000-8000-000000000095';
    const visitorB = '10000000-0000-4000-8000-000000000096';
    await owner();
    for (const [id, marker] of [[visitorA, 'a'], [visitorB, 'b']]) {
      await db.query(`insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at)
        values($1,$2,jsonb_build_object('invexiqs_demo_until',now()+interval '2 hours'),now())`,
        [id, 'demo-' + marker.repeat(32) + '@public-demo.wms.local']);
    }
    await login(admin);
    await expect(db.query('select create_demo_workspace_with_reports($1)', [visitorA])).rejects.toThrow('permission denied');
    await expect(db.query('select end_demo_workspace($1)', [visitorA])).rejects.toThrow('permission denied');
    await owner();
    await db.exec('set role service_role');
    await expect(db.query('select create_demo_workspace_with_reports($1)', [admin])).rejects.toThrow('Expected a server-provisioned demo identity');
    expect((await db.query('select end_demo_workspace($1) ended', [admin])).rows).toEqual([{ended:false}]);
    const a = (await db.query<{id:string}>('select create_demo_workspace_with_reports($1) id', [visitorA])).rows[0].id;
    const b = (await db.query<{id:string}>('select create_demo_workspace_with_reports($1) id', [visitorB])).rows[0].id;
    expect(a).not.toEqual(b);
    expect((await db.query('select create_demo_workspace_with_reports($1) id', [visitorA])).rows).toEqual([{id:a}]);

    await login(visitorA);
    expect((await db.query('select get_user_role() role')).rows).toEqual([{role:'admin'}]);
    expect((await db.query('select product from list_suite_subscriptions() where enabled')).rows).toHaveLength(6);
    expect((await db.query('select id from products where tenant_id in ($1,$2)', [b,tenant])).rows).toHaveLength(0);
    expect((await db.query('select id from purchase_orders')).rows.length).toBeGreaterThan(5);
    expect((await db.query('select id from scan_tasks')).rows.length).toBeGreaterThan(5);
    const report = (await db.query<{
      report: {
        metrics: Record<string, number | null>; previous: Record<string, number | null>;
        trend: { day: string; shipments: number }[]; prior_trend: object[]; warehouses: { warehouse_id: string }[];
        order_aging: { key: string; value: number }[];
      };
    }>("select suite_analytics_report(30) report")).rows[0].report;
    expect(Object.keys(report.metrics)).toHaveLength(37);
    expect(report.metrics.units_shipped).toBeGreaterThan(0);
    expect(report.trend).toHaveLength(30);
    expect(report.trend.reduce((total, day) => total + day.shipments, 0)).toBe(report.metrics.shipments_posted);
    expect(report.warehouses).toHaveLength(2);
    expect(report.prior_trend).toHaveLength(30);
    for (const [previous, metrics] of [[false,report.metrics],[true,report.previous]] as const) {
      for (const [metric, value] of Object.entries(metrics)) {
        const { rows } = await db.query<{ result: { value: number | null; total: number; rows: unknown[] } }>(
          'select suite_analytics_explore(30,null,$1,$2) result', [metric,previous]);
        expect(rows[0].result.value, metric).toEqual(value);
        expect(rows[0].result.rows.length).toBeLessThanOrEqual(40);
      }
    }
    const chartDay = report.trend.find(day => day.shipments > 0)!;
    const point = await db.query<{ result: { total: number; rows: { day: string }[] } }>(
      "select suite_analytics_explore(30,null,'shipments_posted',false,$1,$1) result", [chartDay.day]);
    expect(point.rows[0].result.total).toBe(chartDay.shipments);
    expect(point.rows[0].result.rows.every(row => row.day===chartDay.day)).toBe(true);
    const [age] = report.order_aging;
    const band = await db.query<{ result: { total: number } }>(
      "select suite_analytics_explore(30,null,'open_orders',false,null,null,$1) result",[age.key]);
    expect(band.rows[0].result.total).toBe(age.value);

    await expect(db.query('select suite_analytics_report(1000)')).rejects.toThrow('Choose 7, 30, or 90 days');
    const selected = (await db.query<{ report: { metrics: Record<string, number>; trend: object[] } }>(
      'select suite_analytics_report(7,$1) report', [report.warehouses[0].warehouse_id],
    )).rows[0].report;
    expect(selected.trend).toHaveLength(7);
    expect(selected.metrics.units_in_stock).toBeLessThan(report.metrics.units_in_stock ?? 0);

    expect((await db.query("select (suite_purchasing_report(30)->'metrics'->>'late')::int>0 loaded")).rows).toEqual([{ loaded: true }]);
    expect((await db.query("select jsonb_array_length(suite_commerce_report(30)->'channels') channels")).rows).toEqual([{ channels: 3 }]);
    expect((await db.query("select jsonb_array_length(suite_pos_report(30)->'registers') registers")).rows).toEqual([{ registers: 2 }]);
    expect((await db.query("select (suite_shipping_report(30)->'metrics'->>'late_pickups')::int pickups")).rows).toEqual([{ pickups: 1 }]);
    expect((await db.query("select (suite_manufacturing_report(30)->'metrics'->>'blocked_jobs')::int>0 jobs")).rows).toEqual([{ jobs: true }]);

    expect((await db.query("select po_number from supplier_purchase_history() where po_number='HBR-DEMO-PO-PARTIAL'")).rows).toHaveLength(1);
    const buyer = (await db.query<{id:string}>("select id from customers where name='Seabreeze Market (Sample)'")).rows[0].id;
    expect((await db.query<{store:string | null}>("select portal_storefront($1,'',0)->>'name' store", [buyer])).rows[0].store).toBe('Harborline Wholesale (Sample)');
    await expect(db.query(`update tenants set settings=settings-'is_demo' where id=$1`, [a])).rejects.toThrow('Integration and billing settings require a server operation');
    const carton = (await db.query<{id:string}>(`select id from products where sku='HBR-DEMO-KRAFT'`)).rows[0].id;
    expect(carton).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const dock = (await db.query<{id:string}>(`select id from locations where code='HDC'`)).rows[0].id;
    await db.query(`select receive_inventory(gen_random_uuid(),$1::jsonb)`, [JSON.stringify({
      product_id: carton, location_id: dock, quantity: 4, lot_number: 'VISITOR-RECEIPT', cost_at_receipt: 1.15,
    })]);
    expect((await db.query(`select quantity_on_hand from lots where lot_number='VISITOR-RECEIPT'`)).rows).toEqual([{quantity_on_hand:4}]);
    const sampleOrder = 'HBR-DEMO-SO-AGING';
    await db.query(`select ship_inventory(gen_random_uuid(),jsonb_build_object('order_id',id,'location_id',$1::uuid))
      from sales_orders where order_number=$2`, [dock, sampleOrder]);
    expect((await db.query('select status from sales_orders where order_number=$1', [sampleOrder])).rows).toEqual([{status:'shipped'}]);
    await login(visitorB);
    await expect(db.query('select suite_analytics_report(30,$1)', [report.warehouses[0].warehouse_id])).rejects.toThrow('Choose an active warehouse');
    expect((await db.query(`select id from lots where lot_number='VISITOR-RECEIPT'`)).rows).toHaveLength(0);
    expect((await db.query('select status from sales_orders where order_number=$1', [sampleOrder])).rows).toEqual([{status:'confirmed'}]);

    await owner();
    await db.exec('set role service_role');
    expect((await db.query('select end_demo_workspace($1) ended', [visitorA])).rows).toEqual([{ended:true}]);
    expect((await db.query('select end_demo_workspace($1) ended', [visitorA])).rows).toEqual([{ended:true}]);
    await owner();
    expect((await db.query(`select d.expires_at<=now() and
      d.expires_at=(u.raw_app_meta_data->>'invexiqs_demo_until')::timestamptz ended
      from demo_workspaces d join auth.users u on u.id=d.user_id where d.tenant_id=$1`, [a])).rows)
      .toEqual([{ended:true}]);
    await login(visitorA);
    expect((await db.query('select id from products')).rows).toHaveLength(0);
    await expect(db.query("select suite_analytics_explore(30,null,'inventory_value')")).rejects.toThrow('An active analytics add-on is required');
    expect((await db.query('select product from list_suite_subscriptions() where enabled')).rows).toHaveLength(0);
    await owner();
    await db.exec('set role service_role');
    expect((await db.query('select purge_expired_demo_workspaces(5) removed')).rows).toEqual([{removed:1}]);
    await owner();
    expect((await db.query('select id from auth.users where id=$1',[visitorA])).rows).toHaveLength(0);
    expect((await db.query('select id from stock_movements where tenant_id=$1',[a])).rows).toHaveLength(0);
    expect((await db.query('select id from tenants where id in ($1,$2)',[b,tenant])).rows).toHaveLength(2);
    await expect(db.query('delete from stock_movements where tenant_id=$1',[b])).rejects.toThrow('Stock movements are immutable');
  });
});

describe('expanded Invexiqs add-on workflows', () => {
  let site: string, sku: string, customerId: string, orderId: string;
  const approver = crypto.randomUUID();
  const buyer = crypto.randomUUID();

  async function idOf(sql: string, args: unknown[]) {
    return (await db.query<{ id: string }>(sql, args)).rows[0].id;
  }

  beforeAll(async () => {
    await owner();
    await db.query("update tenant_billing set plan='enterprise',status='active' where tenant_id=$1",[tenant]);
    await db.query("update suite_subscriptions set status='active',current_period_end=now()+interval '1 day' where tenant_id=$1",[tenant]);
    site = await idOf("insert into locations(tenant_id,name,code) values($1,'Suite Counter','SUITE-2') returning id",[tenant]);
    sku = await idOf("insert into products(tenant_id,name,sku,price,cost) values($1,'Suite Carton','SUITE-CARTON',10,2) returning id",[tenant]);
    await db.query("insert into lots(tenant_id,product_id,location_id,lot_number,quantity_on_hand,cost_at_receipt) values($1,$2,$3,'SUITE-BASE',80,2)",[tenant,sku,site]);
    await db.query("insert into auth.users(id,email) values($1,'approver2@example.test'),($2,'repeat-buyer@example.test')",[approver,buyer]);
    await db.query("insert into users(id,tenant_id,email,full_name,role) values($1,$2,'approver2@example.test','Second manager','manager')",[approver,tenant]);
    customerId = await idOf("insert into customers(tenant_id,name,email) values($1,'Repeat Buyer','repeat-buyer@example.test') returning id",[tenant]);
    await db.query('select grant_portal_access($1,$2)',[tenant,customerId]);
  });

  it('snapshots the approval chain and prevents invoice payment approval above received quantities', async () => {
    await owner();
    const supplier = await idOf("insert into suppliers(tenant_id,name) values($1,'Approval Vendor') returning id",[tenant]);
    await login(admin);
    await db.query("select set_purchase_approval_rules(20,true)");
    const steps = [{ label: 'Buyer Review', approver_role: 'manager', minimum_amount: 0 },{ label: 'Finance Review', approver_role: 'admin', minimum_amount: 20 }];
    await db.query("select set_purchase_approval_steps($1::jsonb)",[JSON.stringify(steps)]);
    await login(manager);
    const order = await idOf("select save_purchase_order(null,'PO-TWO-STEP',$1::jsonb,$2::jsonb,true) id",
      [JSON.stringify({ supplier_id:supplier }),JSON.stringify([{product_id:sku,quantity_ordered:5,unit_cost:8}])]);
    await expect(db.query("update purchase_orders set status='approved' where id=$1",[order])).rejects.toThrow();
    await expect(db.query('select decide_purchase_order($1,true)',[order])).rejects.toThrow('different user');
    await login(approver);
    expect((await db.query('select decide_purchase_order($1,true) status',[order])).rows[0]).toEqual({status:'pending_approval'});
    await expect(db.query('select decide_purchase_order($1,true)',[order])).rejects.toThrow('administrator');
    await login(admin);
    expect((await db.query('select decide_purchase_order($1,true) status',[order])).rows[0]).toEqual({status:'approved'});
    await db.query("update purchase_orders set status='sent' where id=$1",[order]);
    const line = await idOf('select id from po_lines where po_id=$1',[order]);
    await db.query('update po_lines set quantity_received=3 where id=$1',[line]);
    const invoice = crypto.randomUUID();
    await db.query("select save_supplier_invoice($1,$2,'VENDOR-55',current_date,current_date+30,0,$3::jsonb,null)",
      [invoice,order,JSON.stringify([{po_line_id:line,quantity:4,unit_cost:8}])]);
    expect((await db.query("select match_supplier_invoice($1,'approve')->>'status' status",[invoice])).rows[0]).toEqual({status:'exception'});
    await db.query('update po_lines set quantity_received=5 where id=$1',[line]);
    expect((await db.query("select match_supplier_invoice($1,'approve')->>'status' status",[invoice])).rows[0]).toEqual({status:'approved'});
    const duplicate = crypto.randomUUID();
    await db.query("select save_supplier_invoice($1,$2,'VENDOR-56',current_date,current_date+30,0,$3::jsonb,null)",
      [duplicate,order,JSON.stringify([{po_line_id:line,quantity:2,unit_cost:8}])]);
    expect((await db.query("select match_supplier_invoice($1,'approve')->>'status' status",[duplicate])).rows[0]).toEqual({status:'exception'});
  });

  it('filters stock history by SKU and warehouse and schedules a private export exactly once', async () => {
    await owner();
    await db.query(`insert into stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,created_at)
      select $1,$2,l.id,$3,9,'receive',now()-interval '1 day' from lots l where l.tenant_id=$1 and l.lot_number='SUITE-BASE'`,[tenant,sku,manager]);
    await login(manager);
    const options = { group_by:'sku', location_id:site, product_id:sku, metrics:['received','net'] };
    expect((await db.query("select preview_analytics_report($1::jsonb,current_date-2,current_date) report",[JSON.stringify(options)])).rows[0])
      .toMatchObject({report:{rows:[{bucket:'SUITE-CARTON',received:9,net:9}],metrics:['received','net']}});
    const id = await idOf(`insert into analytics_reports(tenant_id,user_id,name,metrics,group_by,location_id,product_id,lookback,cadence,email)
      values($1,$2,'SKU Movement',array['received'],'sku',$3,$4,3,'daily',true) returning id`,[tenant,manager,site,sku]);
    await owner();
    expect((await db.query('select schedule_analytics_reports() count')).rows[0]).toMatchObject({count:1});
    expect((await db.query('select schedule_analytics_reports() count')).rows[0]).toMatchObject({count:0});
    await login(other);
    expect((await db.query('select id from analytics_report_runs where report_id=$1',[id])).rows).toHaveLength(0);
    await login(manager);
    expect((await db.query('select data from analytics_report_runs where report_id=$1',[id])).rows[0]).toMatchObject({data:{rows:[{received:9}]}});
  });

  it('reprices repeat orders and reconciles a wholesale return against the invoice balance', async () => {
    await login(admin);
    await db.query("insert into commerce_catalog_products(tenant_id,product_id) values($1,$2) on conflict do nothing",[tenant,sku]);
    await db.query('select save_commerce_terms($1,30)',[customerId]);
    await login(buyer);
    orderId = await idOf("select portal_place_order(gen_random_uuid(),$1,$2::jsonb)->>'order_id' id",
      [customerId,JSON.stringify([{product_id:sku,quantity:4}])]);
    expect((await db.query('select portal_reorder_lines($1,$2) items',[customerId,orderId])).rows[0])
      .toMatchObject({items:[{quantity:4,available:true,product:{id:sku,price:10}}]});
    await login(manager);
    await db.query("select ship_inventory(gen_random_uuid(),jsonb_build_object('order_id',$1::uuid,'location_id',$2::uuid))",[orderId,site]);
    const invoice = await idOf('select issue_commerce_invoice($1) id',[orderId]);
    await db.query("select record_commerce_invoice_payment(gen_random_uuid(),$1,10,'ACH-TEST')",[invoice]);
    await login(buyer);
    const request = crypto.randomUUID();
    await db.query("select request_portal_return($1,$2,$3,$4,1,'Damaged carton')",[request,customerId,orderId,sku]);
    await expect(db.query("select request_portal_return(gen_random_uuid(),$1,$2,$3,4,'Exceeds shipped units')",[customerId,orderId,sku]))
      .rejects.toThrow('eligible shipped');
    await login(manager);
    await db.query("select review_portal_return($1,'accept')",[request]);
    const lots = (await db.query<{ lots: { id: string }[] }>('select commerce_return_lots($1) lots',[request])).rows[0].lots;
    await db.query("select review_portal_return($1,'receive',$2::jsonb,'restock')",[request,JSON.stringify([{lot_id:lots[0].id,quantity:1}])]);
    await login(buyer);
    expect((await db.query('select portal_commerce_account($1) account',[customerId])).rows[0])
      .toMatchObject({account:{netDays:30,invoices:[{paid:10,credit:10,balance:20}],returns:[{status:'received',credit:10}]}});
  });

  it('claims WooCommerce stock and fulfillment updates with a revision that survives overlapping work', async () => {
    await owner();
    const connection = await idOf("insert into woocommerce_connections(tenant_id,name,encrypted_secret) values($1,'Writeback Test','fixture') returning id",[tenant]);
    await db.query("insert into woocommerce_sync_accounts values($1,$2,'https://shop.example.test','fixture',true,true)",[connection,tenant]);
    await db.query("insert into woocommerce_imports(tenant_id,connection_id,external_id,order_id,payload) values($1,$2,900,$3,'{}')",[tenant,connection,orderId]);
    await login(admin);
    await db.query("select save_woo_stock_mapping($1,$2,80,81)",[connection,sku]);
    await owner();
    await db.query('select queue_woo_store_sync($1,$2)',[tenant,connection]);
    const jobs = (await db.query<{ kind: string; claim_id: string; revision: number; payload: object }>(
      'select kind,claim_id,revision,payload from claim_woo_outbound_jobs(10) where connection_id=$1',[connection])).rows;
    expect(jobs).toHaveLength(2);
    const stock = jobs.find(job => job.kind==='stock')!;
    expect(stock.payload).toMatchObject({remoteProduct:80,remoteVariation:81,sku:'SUITE-CARTON'});
    expect(jobs.find(job => job.kind==='shipment')?.payload).toMatchObject({externalId:900,completed:true});
    const open = await idOf("insert into sales_orders(tenant_id,customer_id,order_number,status) values($1,$2,'WOO-STOCK-CHANGE','draft') returning id",[tenant,customerId]);
    await db.query('insert into sales_order_lines(tenant_id,order_id,product_id,quantity_ordered) values($1,$2,$3,2)',[tenant,open,sku]);
    await db.query("update sales_orders set status='confirmed' where id=$1",[open]);
    await db.query('select finish_woo_outbound_job($1,$2,null)',[stock.claim_id,stock.revision]);
    expect((await db.query("select state from woocommerce_outbound_jobs where connection_id=$1 and kind='stock'",[connection])).rows[0])
      .toEqual({state:'pending'});
  });

  it('restricts cashier access and reconciles a cash exchange, drawer payout, and closeout', async () => {
    const register = crypto.randomUUID();
    await login(admin);
    await db.query("select save_pos_register($1,$2,'Cashier Register',true)",[register,site]);
    const shift = await idOf('select open_pos_shift($1,50) id',[register]);
    const saleArgs = [shift,crypto.randomUUID(),JSON.stringify([{ lineType:'product', productId:sku, quantity:2 }])];
    await login(staff);
    await expect(db.query("select post_register_cash_sale($1,$2,$3::jsonb,null,0,20)",saleArgs)).rejects.toThrow();
    await login(admin);
    await db.query('select set_pos_register_operator($1,$2,true)',[register,staff]);
    await login(staff);
    expect((await db.query("select sku,price from pos_search_products('SUITE-CARTON',1)")).rows[0]).toMatchObject({sku:'SUITE-CARTON'});
    await expect(db.query('select post_register_cash_sale($1,$2,$3::jsonb,null,10,20)',saleArgs)).rejects.toThrow('manager');
    await db.query('select post_register_cash_sale($1,$2,$3::jsonb,null,0,20)',saleArgs);
    await expect(db.query('select * from pos_reconciliation()')).rejects.toThrow();
    await login(manager);
    const sale = await idOf('select id from pos_sales where request_id=$1',[saleArgs[1]]);
    const lines = (await db.query<{ receipt: { lines: { id: string }[] } }>('select pos_return_receipt($1) receipt',[sale])).rows[0].receipt.lines;
    const refundId = crypto.randomUUID();
    const refund = await db.query("select post_pos_return($1,$2,$3,$4::jsonb,'Exchange',$5::jsonb,0) receipt",
      [refundId,sale,shift,JSON.stringify([{shipment_line_id:lines[0].id,quantity:1,disposition:'restock'}]),
      JSON.stringify([{lineType:'product',productId:sku,quantity:1}])]);
    expect(refund.rows[0]).toMatchObject({receipt:{amount:10,status:'refunded',exchange_receipt:{change:0}}});
    await db.query("select record_pos_drawer_entry(gen_random_uuid(),$1,-5,'Till payout')",[shift]);
    expect((await db.query("select close_pos_shift($1,65,null) receipt",[shift])).rows[0]).toMatchObject({receipt:{expected_cash:65,variance:0}});
  });

  it('prevents duplicate freight bookings, supports reconciliation, and records delivery proof', async () => {
    await owner();
    const load = await idOf(`insert into freight_loads(tenant_id,location_id,destination,carrier,equipment,planned_pickup,created_by)
      values($1,$2,'Buyer Dock','LTL Test','ltl',now()+interval '1 day',$3) returning id`,[tenant,site,manager]);
    const carrier = await idOf(`insert into freight_ltl_carriers(tenant_id,name,provider_account_id,encrypted_credentials)
      values($1,'Carrier test','se-12345','fixture') returning id`,[tenant]);
    const quote = await idOf(`insert into freight_ltl_quotes(tenant_id,load_id,carrier_id,provider_quote_id,carrier_name,amount,currency,shipment,load_signature,expires_at)
      values($1,$2,$3,gen_random_uuid(),'Carrier test',150,'USD','{}',freight_load_signature($1,$2),now()+interval '1 day') returning id`,[tenant,load,carrier]);
    expect((await db.query("select claim_freight_pickup($1,$2,$3)->>'status' status",[tenant,quote,manager])).rows[0]).toEqual({status:'claimed'});
    expect((await db.query("select claim_freight_pickup($1,$2,$3)->>'status' status",[tenant,quote,manager])).rows[0]).toEqual({status:'booking'});
    await db.query("update freight_ltl_bookings set created_at=now()-interval '4 minutes' where load_id=$1",[load]);
    await login(admin);
    await db.query("select reconcile_freight_pickup($1,'confirmed','CONFIRMED-1')",[load]);
    await owner();
    await expect(db.query("update freight_loads set destination='Another Dock' where id=$1",[load])).rejects.toThrow('carrier');
    await db.query("update freight_loads set status='dispatched',dispatched_at=now()-interval '1 hour' where id=$1",[load]);
    await login(manager);
    await db.query("select record_freight_delivery($1,'Dock A',now(),'POD-1',null)",[load]);
    expect((await db.query("select status,delivered_at is not null has_delivery from freight_loads where id=$1",[load])).rows[0])
      .toEqual({status:'delivered',has_delivery:true});
  });

  it('uses pinned multi-level revisions, rejects overlapping center hours, and resolves partial rework', async () => {
    await owner();
    const childProduct = await idOf("insert into products(tenant_id,name,sku) values($1,'Sub Assembly','SUB-NEW') returning id",[tenant]);
    const output = await idOf("insert into products(tenant_id,name,sku) values($1,'Finished Assembly','MFG-NEW') returning id",[tenant]);
    const childKit = await idOf("insert into kits(tenant_id,product_id,name) values($1,$2,'Subassembly') returning id",[tenant,childProduct]);
    const finishedKit = await idOf("insert into kits(tenant_id,product_id,name) values($1,$2,'Finished Assembly') returning id",[tenant,output]);
    await login(manager);
    const child = crypto.randomUUID(), released = crypto.randomUUID(), center = crypto.randomUUID(), job = crypto.randomUUID();
    await db.query("select release_manufacturing_bom($1,$2,'Sub A',$3::jsonb)",[child,childKit,JSON.stringify([{product_id:sku,quantity:2}])]);
    await db.query("select release_manufacturing_bom($1,$2,'Final B',$3::jsonb)",[released,finishedKit,JSON.stringify([
      {product_id:childProduct,quantity:2,subassembly_revision:child},
    ])]);
    await owner();
    const remoteSite = await idOf("insert into locations(tenant_id,name,code) values($1,'Empty Manufacturing Site','MFG-EMPTY') returning id",[tenant]);
    await login(manager);
    const remoteCenter = crypto.randomUUID(), remoteJob = crypto.randomUUID();
    await db.query("select save_manufacturing_center($1,$2,'EMPTY','Empty Assembly',true)",[remoteCenter,remoteSite]);
    await db.query("select plan_revision_work_order($1,$2,1,current_date,null,$3,now(),now()+interval '1 hour')",[remoteJob,released,remoteCenter]);
    await db.query("select update_production_job($1,'start')",[remoteJob]);
    await expect(db.query('select post_manufacturing_run(gen_random_uuid(),$1,1,0,0,0,0,null)',[remoteJob])).rejects.toThrow('work center warehouse');
    await db.query("select save_manufacturing_center($1,$2,'ASSEM','Assembly',true)",[center,site]);
    await db.query("select plan_revision_work_order($1,$2,4,current_date,null,$3,now(),now()+interval '1 hour')",[job,released,center]);
    await expect(db.query("select plan_revision_work_order(gen_random_uuid(),$1,2,current_date,null,$2,now(),now()+interval '2 hours')",[released,center]))
      .rejects.toThrow('already booked');
    await db.query("select update_production_job($1,'start')",[job]);
    const first = crypto.randomUUID();
    const run = await db.query('select post_manufacturing_run($1,$2,1,0,1,2,0,null) run',[first,job]);
    expect(run.rows[0]).toMatchObject({run:{good:1,rework:1,material_cost:16}});
    expect((await db.query('select post_manufacturing_run($1,$2,1,0,1,2,0,null) run',[first,job])).rows).toEqual(run.rows);
    await db.query('select post_manufacturing_run(gen_random_uuid(),$1,1,1,0,2,0,null)',[job]);
    expect((await db.query('select status from production_jobs where id=$1',[job])).rows[0]).toEqual({status:'in_progress'});
    await db.query('select resolve_manufacturing_rework($1,1,0,3,1)',[first]);
    expect((await db.query('select status,produced_quantity,scrapped_quantity,rework_quantity from production_jobs where id=$1',[job])).rows[0])
      .toEqual({status:'completed',produced_quantity:3,scrapped_quantity:1,rework_quantity:0});
  });
});
