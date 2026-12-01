import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { parseSetupCsv } from '@/lib/setup-csv';

let db: PGlite;
let legacyBackup: Blob;
const admin = crypto.randomUUID();
const manager = crypto.randomUUID();
const staff = crypto.randomUUID();
const outsider = crypto.randomUUID();
const tenant = crypto.randomUUID();
const otherTenant = crypto.randomUUID();
const site = crypto.randomUUID();
const bin = crypto.randomUUID();
const customer = crypto.randomUUID();
const product = crypto.randomUUID();
const otherProduct = crypto.randomUUID();
const box = crypto.randomUUID();
const cartonCase = crypto.randomUUID();
const originalLot = crypto.randomUUID();

async function login(user: string) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  await db.exec('set role authenticated');
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key,email text,
      raw_user_meta_data jsonb default '{}',raw_app_meta_data jsonb default '{}',email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function uuid_generate_v4() returns uuid language sql as $$select gen_random_uuid()$$;
    grant usage on schema auth,public to authenticated,service_role,anon;
    alter default privileges in schema public grant all on tables to authenticated,service_role;
    grant execute on function auth.uid() to public;`);
  const migrations = readdirSync('supabase/migrations').sort();
  async function migrate(files: string[]) {
    for (const file of files) {
      await db.exec(readFileSync('supabase/migrations/'+file, 'utf8').replace(/create extension if not exists "uuid-ossp";/gi,''));
    }
  }
  await migrate(migrations.filter(name => name<'00084'));
  await db.query("insert into tenants(id,name,slug) values($1,'Legacy Demo','legacy-benchmark'),($2,'Separate Warehouse','separate-benchmark')", [tenant,otherTenant]);
  for (const [id, company, role] of [[admin,tenant,'admin'],[manager,tenant,'manager'],[staff,tenant,'staff'],[outsider,otherTenant,'admin']]) {
    await db.query('insert into auth.users(id,email) values($1,$2)', [id,id+'@example.test']);
    await db.query('insert into users(id,tenant_id,email,full_name,role) values($1,$2,$3,$4::text,$4::text::user_role)', [id,company,id+'@example.test',role]);
  }
  await db.query("insert into tenant_billing(tenant_id,plan,status) values($1,'enterprise','active'),($2,'enterprise','active')", [tenant, otherTenant]);
  await db.query("insert into locations(id,tenant_id,name,code) values($1,$2,'Main','MAIN')", [site,tenant]);
  await db.query("insert into bins(id,tenant_id,location_id,bin_code) values($1,$2,$3,'P-01')", [bin,tenant,site]);
  await db.query("insert into customers(id,tenant_id,name) values($1,$2,'Sample Buyer')", [customer,tenant]);
  await db.query("insert into products(id,tenant_id,sku,name,cost,price,is_lot_tracked) values($1,$2,'EA-01','Packing Item',0.5,2,true),($3,$4,'OUT-01','Outside Item',1,4,false)", [product,tenant,otherProduct,otherTenant]);
  await db.query("insert into lots(id,tenant_id,product_id,lot_number,quantity_on_hand,cost_at_receipt,location_id,status) values($1,$3,$2,'LEGACY-1',10,1.2345,$4,'expired')", [originalLot,product,tenant,site]);
  await db.query("insert into product_uom_conversions(id,tenant_id,product_id,uom_name,conversion_factor,is_orderable,is_sellable) values($1,$3,$4,'BX',24,true,true),($2,$3,$4,'CS',288,true,true)", [box,cartonCase,tenant,product]);
  legacyBackup = await db.dumpDataDir('gzip');
  await migrate(migrations.filter(name => name>='00084'));
}, 30000);

afterAll(async () => { await db?.close(); });

describe('exact package posting on an upgraded warehouse', () => {
  it('preserves the existing stock, product name and conversion factors', async () => {
    const restore = new PGlite({ loadDataDir: legacyBackup });
    try {
      expect((await restore.query('select quantity_on_hand,cost_at_receipt from lots where id=$1',[originalLot])).rows)
        .toEqual([{quantity_on_hand:10,cost_at_receipt:'1.2345'}]);
    } finally { await restore.close(); }
    await login(admin);
    expect((await db.query('select lot_number,quantity_on_hand,cost_at_receipt from lots where id=$1',[originalLot])).rows)
      .toEqual([{lot_number:'LEGACY-1',quantity_on_hand:10,cost_at_receipt:'1.2345'}]);
    expect((await db.query('select conversion_factor from product_uom_conversions where id=$1',[box])).rows)
      .toEqual([{conversion_factor:'24.0000'}]);
    await expect(db.query("update products set unit_of_measure='case' where id=$1",[product])).rejects.toThrow('stock unit is fixed');
  });

  it('posts one case, one box and three each with exact stock and valuation and retains the posted factor', async () => {
    await login(admin);
    const receiveId = crypto.randomUUID();
    const receipt = { product_id: product, lot_number: 'CASE-288', quantity: '1', cost_at_receipt: '144', cost_basis: 'package' };
    const received = await db.query<{r:{lot_id:string;stock_quantity:number}}>(
      'select receive_pack_units($1,$2,$3,$4,288) r',[receiveId,receipt,bin,cartonCase]);
    expect(received.rows[0].r.stock_quantity).toBe(288);
    const newLot = received.rows[0].r.lot_id;
    await db.query("update product_uom_conversions set conversion_factor=300 where id=$1",[cartonCase]);
    expect((await db.query('select receive_pack_units($1,$2,$3,$4,288) r',[receiveId,receipt,bin,cartonCase])).rows).toEqual(received.rows);
    await expect(db.query('select receive_pack_units($1,$2,$3,$4,288)',[crypto.randomUUID(),receipt,bin,cartonCase])).rejects.toThrow('receiving unit has changed');
    await db.query("update product_uom_conversions set conversion_factor=288 where id=$1",[cartonCase]);
    const shipId = crypto.randomUUID();
    const shipment = { customer_id:customer, location_id:site, lines:[
      { product_id:product, quantity:24, unit_price:'2', package:{ conversion_id:box, quantity:'1', factor:24 } },
      { product_id:product, quantity:3, unit_price:'2' },
    ] };
    const shipped = await db.query<{r:{shipment_id:string}}>('select ship_with_packages($1,$2,false) r',[shipId,shipment]);
    expect((await db.query('select ship_with_packages($1,$2,false) r',[shipId,shipment])).rows).toEqual(shipped.rows);
    expect((await db.query('select quantity_on_hand,cost_at_receipt from lots where id=$1',[newLot])).rows)
      .toEqual([{quantity_on_hand:261,cost_at_receipt:'0.5000'}]);
    expect((await db.query('select sum(s.quantity*l.cost_at_receipt) cost from shipment_lines s join lots l on l.id=s.lot_id where s.shipment_id=$1',[shipped.rows[0].r.shipment_id])).rows)
      .toEqual([{cost:'13.5000'}]);
    expect((await db.query("select units->0->>'factor' factor from inventory_package_postings where tenant_id=$1 and request_id=$2",[tenant,receiveId])).rows)
      .toEqual([{factor:'288.0000'}]);
  });

  it('resolves tenant-scoped package codes and rejects ambiguous configuration', async () => {
    await login(admin);
    await db.query("update product_uom_conversions set barcode='PKG-BOX-01',sku_alias='ITEM-BOX' where id=$1",[box]);
    await expect(db.query("update product_uom_conversions set barcode='pkg-box-01' where id=$1",[cartonCase])).rejects.toThrow('already assigned');
    await login(staff);
    expect((await db.query("select product_id,packaging from resolve_warehouse_item_code('PKG-BOX-01')")).rows)
      .toEqual([{product_id:product,packaging:'BX'}]);
    expect((await db.query('select * from inventory_package_postings')).rows).toHaveLength(0);
    await login(outsider);
    expect((await db.query("select * from resolve_warehouse_item_code('ITEM-BOX')")).rows).toHaveLength(0);
  });
});

describe('staged warehouse migration', () => {
  const stage = 'select stage_migration_batch($1,$2,$3,$4,$5,$6,$7) result';
  const advance = 'select advance_migration_batch($1,$2,$3) result';
  async function upload(csv:string, id=crypto.randomUUID()) {
    const { rows, errors } = parseSetupCsv(csv,'opening',{},true);
    const result = await db.query<{result:{id:string;status:string;errors:string[];reconciliation:Record<string,unknown>}}>(
      stage,[id,'opening',site,JSON.stringify(rows),{},JSON.stringify(errors),'a'.repeat(64)]);
    return result.rows[0].result;
  }

  it('gates all direct mutations and shows row errors without posting stock', async () => {
    await login(admin);
    await expect(upload('sku,bin,quantity\nEA-01,INVALID,oops')).rejects.toThrow('disabled');
    await db.exec('reset role');
    await db.query("insert into warehouse_upgrade_flags values($1,'staged_migration')",[tenant]);
    await login(manager);
    const invalid = await upload('sku,bin,quantity\nEA-01,INVALID,oops\nEA-01,P-01,4');
    expect(invalid.errors.join(' ')).toMatch(/quantity/);
    expect(invalid.errors.join(' ')).toMatch(/duplicate/);
    expect(invalid.errors.join(' ')).toMatch(/bin/);
    expect(invalid.errors.join(' ')).toMatch(/lot number/i);
    expect((await db.query("select id from lots where lot_number='OPENING'")).rows).toHaveLength(0);
    await expect(db.query(advance,[invalid.id,'approve',false])).rejects.toThrow('Administrator approval required');
  });

  it('reconciles mixed units and exact cost before idempotent posting', async () => {
    await login(admin);
    const batch = await upload('sku,bin,quantity,lot,unit,factor,source_cost\nEA-01,P-01,1,MIG-BOX,BX,24,12\nEA-01,P-01,3,MIG-EACH,,,0.5');
    expect(batch.errors).toEqual([]);
    expect(batch.reconciliation).toMatchObject({rows:2,stock_units:27,source_value:13.5,target_value:13.5});
    expect((await db.query("select id from lots where lot_number like 'MIG-%'")).rows).toHaveLength(0);
    await db.query(advance,[batch.id,'approve',false]);
    const applied = await db.query(advance,[batch.id,'commit',false]);
    expect((await db.query(advance,[batch.id,'commit',false])).rows).toEqual(applied.rows);
    expect((await db.query("select sum(quantity_on_hand)::int units from lots where lot_number like 'MIG-%'")).rows).toEqual([{units:27}]);
    await login(outsider);
    expect((await db.query('select id from migration_batches where id=$1',[batch.id])).rows).toHaveLength(0);
  });

  it('blocks mismatched valuation, missing-cost approval and a stale preview', async () => {
    await login(admin);
    const mismatch = await upload('sku,bin,quantity,lot,source_cost\nEA-01,P-01,1,MIG-WRONG,6');
    expect(mismatch.errors.join(' ')).toMatch(/source cost differs/);
    await expect(db.query(advance,[mismatch.id,'approve',true])).rejects.toThrow('valid staged batch');
    const stale = await upload('sku,bin,quantity,lot\nEA-01,P-01,1,MIG-STALE');
    await expect(db.query(advance,[stale.id,'approve',false])).rejects.toThrow('valuation is unavailable');
    await db.query(advance,[stale.id,'approve',true]);
    await db.query("update products set cost=0.75 where id=$1",[product]);
    await expect(db.query(advance,[stale.id,'commit',false])).rejects.toThrow('records have changed');
  });
});

describe('developer API database boundary', () => {
  const readOnly = 'b'.repeat(64);
  const write = 'c'.repeat(64);
  const rotated = 'd'.repeat(64);
  let keyId: string;

  it('requires the opt-in and administrator, and keeps another tenant invisible', async () => {
    await login(admin);
    await expect(db.query("select issue_developer_credential($1,'Inventory',array['inventory:read'])",[readOnly])).rejects.toThrow('unavailable');
    await db.exec('reset role');
    await db.query("insert into warehouse_upgrade_flags values($1,'developer_api')",[tenant]);
    await login(manager);
    await expect(db.query("select issue_developer_credential($1,'Inventory',array['inventory:read'])",[readOnly])).rejects.toThrow('unavailable');
    await login(admin);
    await db.query("select issue_developer_credential($1,'Inventory',array['inventory:read'])",[readOnly]);
    keyId = (await db.query<{id:string}>("select issue_developer_credential($1,'Inbound',array['inventory:receive','events:read']) id",[write])).rows[0].id;
    await expect(db.query('select digest from developer_credentials')).rejects.toThrow('permission denied');
    await expect(db.query('select developer_list_inventory($1,null,10)',[readOnly])).rejects.toThrow('permission denied');
    await db.exec('reset role; set role service_role');
    const inventory = await db.query<{result:{id:string}[]}>('select developer_list_inventory($1,null,10) result',[readOnly]);
    expect(inventory.rows[0].result.map(row => row.id)).toEqual([product]);
    await expect(db.query('select developer_list_events($1,null,10)',[readOnly])).rejects.toThrow('lacks scope');
  });

  it('posts one canonical receipt per request and writes one stable audit event', async () => {
    await db.exec('reset role; set role service_role');
    const request = crypto.randomUUID();
    const receive = 'select developer_post_receipt($1,$2,$3,$4) result';
    const receipt = { product_id:product, lot_number:'API-FIXTURE-LOT', quantity:'8', cost_at_receipt:'0.75' };
    const first = await db.query(receive,[write,request,receipt,bin]);
    expect((await db.query(receive,[write,request,receipt,bin])).rows).toEqual(first.rows);
    await expect(db.query(receive,[write,request,{...receipt,quantity:'9'},bin])).rejects.toThrow('Idempotency key');
    await expect(db.query(receive,[write,crypto.randomUUID(),{...receipt,product_id:otherProduct},bin])).rejects.toThrow('Product not found');
    await login(admin);
    expect((await db.query('select actor_id,credential_id,delta,origin from warehouse_inventory_events where correlation_id=$1',[request])).rows)
      .toEqual([{actor_id:admin,credential_id:keyId,delta:8,origin:'developer_api'}]);
    await expect(db.query('update warehouse_inventory_events set delta=0 where correlation_id=$1',[request])).rejects.toThrow('permission denied');
    await login(outsider);
    expect((await db.query('select id from warehouse_inventory_events where correlation_id=$1',[request])).rows).toHaveLength(0);
  });

  it('rotates and revokes without returning a usable old key', async () => {
    await login(admin);
    const result = await db.query<{id:string}>("select issue_developer_credential($1,'Inbound',array['inventory:receive','events:read'],$2) id",[rotated,keyId]);
    await db.exec('reset role; set role service_role');
    expect((await db.query('select developer_credential_access($1) access',[write])).rows).toEqual([{access:null}]);
    expect((await db.query<{access:{id:string}}>('select developer_credential_access($1) access',[rotated])).rows[0].access).toMatchObject({id:result.rows[0].id});
    await login(admin);
    await db.query('select revoke_developer_credential($1)',[result.rows[0].id]);
    await db.exec('reset role; set role service_role');
    await expect(db.query('select developer_list_events($1,null,10)',[rotated])).rejects.toThrow('Credential invalid');
  });
});

describe('assessed synthetic practice', () => {
  it('scores recorded warehouse workflows, preserves training history and leaves source stock untouched', async () => {
    const visitor = crypto.randomUUID();
    const mail = 'demo-' + visitor.replaceAll('-','') + '@public-demo.wms.local';
    await login(admin);
    expect((await db.query('select academy_can_start() enabled')).rows).toEqual([{enabled:false}]);
    await db.exec('reset role');
    const before = (await db.query('select sum(quantity_on_hand)::int units from lots where tenant_id=$1',[tenant])).rows;
    await db.query("insert into warehouse_upgrade_flags values($1,'academy_training')",[tenant]);
    await db.query(`insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
      values($1,$2,now(),jsonb_build_object('invexiqs_demo_until',now()+interval '2 hours','invexiqs_academy',true))`,[visitor,mail]);
    await db.exec('set role service_role');
    const sandbox = (await db.query<{id:string}>('select create_demo_workspace_with_reports($1) id',[visitor])).rows[0].id;
    await db.query('select begin_academy_attempt($1,$2)',[admin,visitor]);
    await login(visitor);
    const score = 'select score_academy_assessment($1,$2) result';
    const correct = {receiving:'lot',counts:'review',reservation:'available',query:'72'};
    await expect(db.query(score,['associate-1',correct])).rejects.toThrow('Complete all practice exercises');
    const warehouse = (await db.query<{id:string}>("select id from locations where code='HDC'")).rows[0].id;
    const carton = (await db.query<{id:string}>("select id from products where sku='HBR-DEMO-KRAFT'")).rows[0].id;
    const variance = (await db.query<{id:string}>("select id from cycle_counts where count_number='HBR-DEMO-CC-REVIEW'")).rows[0].id;
    const order = (await db.query<{id:string}>("select id from sales_orders where order_number='HBR-DEMO-SO-AGING'")).rows[0].id;
    await db.query('select receive_inventory(gen_random_uuid(),$1)',[{product_id:carton,lot_number:'ACADEMY-RECEIPT-1',quantity:4,cost_at_receipt:1.15}]);
    await db.query('select post_cycle_count($1)',[variance]);
    await db.query('select ship_inventory(gen_random_uuid(),jsonb_build_object($1::text,$2::uuid,$3::text,$4::uuid))',
      ['order_id',order,'location_id',warehouse]);
    expect((await db.query('select academy_sample_query() sample')).rows).toEqual([{sample:[{sku:'CARTON',stock_units:72},{sku:'TAPE',stock_units:8}]}]);
    expect((await db.query<{result:Record<string,unknown>}>(score,['associate-1',{...correct,query:'48'}])).rows[0].result).toMatchObject({score:3,attempts:1,certificate_id:null});
    const completed = (await db.query<{result:{certificate_id:string;completed_at:string}}>(score,['associate-1',correct])).rows[0].result;
    expect(completed).toMatchObject({score:4,attempts:2});
    expect(completed.certificate_id).toBeTruthy();
    await login(outsider);
    expect((await db.query('select academy_workspace() workspace')).rows).toEqual([{workspace:null}]);
    await expect(db.query('select academy_sample_query()')).rejects.toThrow('training sandbox');
    await db.exec('reset role; set role service_role');
    await db.query('select end_demo_workspace($1)',[visitor]);
    await db.query('select purge_expired_demo_workspaces(120)');
    await db.exec('reset role');
    expect((await db.query('select sum(quantity_on_hand)::int units from lots where tenant_id=$1',[tenant])).rows).toEqual(before);
    expect((await db.query('select id from tenants where id=$1',[sandbox])).rows).toHaveLength(0);
    await login(admin);
    expect((await db.query<{workspace:Record<string,unknown>}>('select academy_workspace() workspace')).rows[0].workspace)
      .toMatchObject({mode:'launch',history:[{id:completed.certificate_id,completed_at:completed.completed_at}]});
  },10000);
});

describe('gated 3PL manual billing', () => {
  it('versions client rates, snapshots approved work, drafts once, and reverses a finalized service', async () => {
    await login(admin);
    const register = "select register_logistics_client($1,$2,'USD',2) id";
    await expect(db.query(register,['CLIENT-A','Sample Client A'])).rejects.toThrow('3PL pilot billing is disabled');
    await db.exec('reset role');
    await db.query("insert into warehouse_upgrade_flags values($1,'three_pl'),($2,'three_pl')",[tenant,otherTenant]);
    await login(admin);
    const a = (await db.query<{id:string}>(register,['CLIENT-A','Sample Client A'])).rows[0].id;
    const b = (await db.query<{id:string}>(register,['CLIENT-B','Sample Client B'])).rows[0].id;
    const addRate = "select add_logistics_rate($1,'storage','pallet_day',$2,$3,0)";
    const useRate = "select review_logistics_service($1,'approve')";
    const record = "select record_logistics_service($1,$2,'storage','pallet_day',$3,2,$4,'Two sample pallets')";
    await db.query(addRate,[a,'2026-01-01',2]);
    await db.query(addRate,[a,'2026-01-04',3]);
    const records = [crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID()];
    for (const [index,id] of records.entries()) {
      const data = [id,a,'2026-01-0'+(index+1),'PALLET-DAY-'+index];
      await db.query(record,data);
      await db.query(record,data);
      await db.query(useRate,[id]);
    }
    const missingRate = crypto.randomUUID();
    await db.query(record,[missingRate,b,'2026-01-01','PALLET-DAY-0']);
    await expect(db.query(useRate,[missingRate])).rejects.toThrow('applicable rate');
    await db.query("select review_logistics_service($1,'cancel')",[missingRate]);
    const prepare = 'select prepare_logistics_statement($1,$2,$3,$4,$5) result';
    const preview = (await db.query<{result:{total:number;lines:unknown[]}}>(prepare,[null,a,'2026-01-01','2026-01-03',false])).rows[0].result;
    expect(preview).toMatchObject({total:12,currency:'USD'});
    expect(preview.lines).toHaveLength(3);
    expect((await db.query<{result:Record<string,unknown>}>(prepare,[null,a,'2026-01-04','2026-01-04',false])).rows[0].result).toMatchObject({total:6});
    expect((await db.query<{result:Record<string,unknown>}>(prepare,[null,b,'2026-01-01','2026-01-03',false])).rows[0].result).toMatchObject({total:0,lines:[]});
    const draft = crypto.randomUUID();
    const args = [draft,a,'2026-01-01','2026-01-03',true];
    const issued = await db.query(prepare,args);
    expect((await db.query(prepare,args)).rows).toEqual(issued.rows);
    await db.query('select finalize_logistics_statement($1)',[draft]);
    const reversal = [crypto.randomUUID(),records[0],'2026-01-04','Correction after review'];
    await db.query('select reverse_logistics_service($1,$2,$3,$4)',reversal);
    await db.query('select reverse_logistics_service($1,$2,$3,$4)',reversal);
    expect((await db.query<{result:Record<string,unknown>}>(prepare,[null,a,'2026-01-04','2026-01-04',false])).rows[0].result)
      .toMatchObject({total:2,lines:expect.arrayContaining([{amount:6},{amount:-4}].map(item=>expect.objectContaining(item)))});
    await login(manager);
    expect((await db.query('select id from logistics_clients')).rows).toHaveLength(0);
    await login(outsider);
    await expect(db.query<{result:Record<string,unknown>}>(prepare,[null,a,'2026-01-01','2026-01-03',false])).rejects.toThrow('Billing client not found');
  });
});

describe('pack-aware purchasing and returns', () => {
  it('keeps the PO in ordered units while posting a partial receipt and a supplier return to base stock', async () => {
    await login(admin);
    const vendor = crypto.randomUUID();
    await db.query("insert into suppliers(id,tenant_id,name) values($1,$2,'Pack Supplier')",[vendor,tenant]);
    const order = (await db.query<{id:string}>('select save_purchase_order(null,$1,$2,$3,false) id',[
      'PACKAGE-PO-FIXTURE',{supplier_id:vendor,location_id:site},
      JSON.stringify([{product_id:product,quantity_ordered:72,unit_cost:0.5,package:{conversion_id:box,quantity:'3',factor:24}}]),
    ])).rows[0].id;
    const line = (await db.query<{id:string}>('select id from po_lines where po_id=$1',[order])).rows[0].id;
    expect((await db.query("select package_snapshot->>'unit' unit,package_snapshot->>'quantity' ordered from po_lines where id=$1",[line])).rows)
      .toEqual([{unit:'BX',ordered:'3'}]);
    await db.exec('reset role');
    await db.query("update purchase_orders set status='approved' where id=$1",[order]);
    await login(admin);
    const receiveId = crypto.randomUUID();
    const args = [receiveId,order,site,JSON.stringify([{po_line_id:line,quantity_to_receive:48,damaged_quantity:0,
      lot_number:'PO-PARTIAL-PACK',package:{conversion_id:box,quantity:'2',factor:24}}])];
    const posted = await db.query('select receive_purchase_order($1,$2,$3,$4)',args);
    expect((await db.query('select receive_purchase_order($1,$2,$3,$4)',args)).rows).toEqual(posted.rows);
    const lot = (await db.query<{id:string}>("select id from lots where lot_number='PO-PARTIAL-PACK'")).rows[0].id;
    const returnId = crypto.randomUUID();
    const payload = {return_type:'supplier_rma',supplier_id:vendor,reason:'Return one case box',lines:[{
      product_id:product,lot_id:lot,quantity:24,disposition:'return_to_supplier',
      package:{conversion_id:box,quantity:'1',factor:24},
    }]};
    await db.query('select process_return($1,$2)',[returnId,payload]);
    await db.query('select process_return($1,$2)',[returnId,payload]);
    expect((await db.query('select quantity_on_hand from lots where id=$1',[lot])).rows).toEqual([{quantity_on_hand:24}]);
    expect((await db.query('select quantity_ordered,quantity_received from po_lines where id=$1',[line])).rows)
      .toEqual([{quantity_ordered:72,quantity_received:48}]);
    expect((await db.query('select count(*)::int posted from inventory_package_postings where request_id in ($1,$2)',[receiveId,returnId])).rows)
      .toEqual([{posted:2}]);
  });
});
