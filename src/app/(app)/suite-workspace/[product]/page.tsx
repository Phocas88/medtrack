import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { AnalyticsPerformance } from '@/components/suite/analytics-report';
import { AnalyticsWorkspace } from '@/components/suite/analytics-workspace';
import { CommercePerformance } from '@/components/suite/commerce-report';
import { CommerceWorkspace } from '@/components/suite/commerce-workspace';
import { ManufacturingPerformance } from '@/components/suite/manufacturing-report';
import { ManufacturingWorkspace } from '@/components/suite/manufacturing-workspace';
import { POSPerformance } from '@/components/suite/pos-report';
import { POSWorkspace } from '@/components/suite/pos-workspace';
import { PurchasingPerformance } from '@/components/suite/purchasing-report';
import { PurchasingWorkspace } from '@/components/suite/purchasing-workspace';
import { ReportFilters } from '@/components/suite/report-ui';
import { ShippingPerformance } from '@/components/suite/shipping-report';
import { ShippingWorkspace } from '@/components/suite/shipping-workspace';
import { PurchaseControls } from '@/components/suite/purchase-controls';
import { CommerceAccountWorkspace, WooWriteback } from '@/components/suite/commerce-account-workspace';
import { PosServiceWorkspace } from '@/components/suite/pos-service-workspace';
import { ProductionControlWorkspace } from '@/components/suite/production-control-workspace';
import { FreightServiceWorkspace } from '@/components/suite/freight-service-workspace';
import { SuiteSetupGuide } from '@/components/suite/setup-guide';
import { ReportBuilder } from '@/components/suite/report-builder';
import { PageHeader } from '@/components/ui/page-header';
import { HarborlineDemoLink } from '@/components/workspace/harborline-demo-link';
import { demoSessionExpiry } from '@/lib/demo-session';
import { getSuiteProduct, type SuiteProductId } from '@/lib/product-suite';
import {
  reportPeriods, suiteReportHref, suiteViews, type AnalyticsReport, type CommerceReport, type ManufacturingReport,
  type POSReport, type PurchasingReport, type ReportPeriod, type ShippingReport,
} from '@/lib/suite-reports';
import { createClient } from '@/lib/supabase/server';
import { cn } from '@/lib/utils';

type Props = {
  params: Promise<{ product: string }>;
  searchParams: Promise<{ view?: string; days?: string; warehouse?: string; job?: string }>;
};
type Db = Awaited<ReturnType<typeof createClient>>;
type Context = {
  db: Db; slug: SuiteProductId; tenantId: string; userId: string; admin: boolean; currency: string; workspaceName: string;
  days: ReportPeriod; view: string; warehouse?: string; job?: string;
};

function rows<T>(result: { data: T[] | null; error: unknown }): T[] {
  if (result.error) throw new Error('Could not load the add-on workspace.');
  return result.data ?? [];
}

function record<T>(result: { data: T | null; error: unknown }): T | null {
  if (result.error) throw new Error('Could not load the add-on workspace.');
  return result.data;
}

async function report<T>(db: Db, product: SuiteProductId, days: ReportPeriod, warehouse?: string): Promise<T> {
  const result = await db.rpc(`suite_${product}_report`, product === 'analytics' ?
    { p_days: days, p_location: warehouse ?? null } : { p_days: days });
  if (result.error || !result.data) {
    console.error('Add-on report unavailable', { product, code: result.error?.code });
    throw new Error('Could not load the add-on report.');
  }
  return result.data as T;
}

export default async function SuiteProductWorkspacePage({ params, searchParams }: Props) {
  const [route, filters] = await Promise.all([params, searchParams]);
  const product = getSuiteProduct(route.product);
  if (!product) notFound();
  const db = await createClient();
  const [access, identity] = await Promise.all([
    db.rpc('suite_has_access', { p_product: product.slug }), db.auth.getUser(),
  ]);
  if (identity.error || !identity.data.user) {
    redirect(`/auth/login?redirect=${encodeURIComponent(suiteReportHref(product.slug, 'overview'))}`);
  }
  if (access.error) throw new Error('Could not check add-on access.');
  if (!access.data) {
    return <div className="space-y-4">
      <PageHeader product={product.slug} title={`${product.name} Add-on`} description="An active subscription is required to open this workspace." />
      <Link href="/suite-workspace" className="font-semibold text-primary underline">Back to Invexiqs Suite</Link>
    </div>;
  }

  const profile = await db.from('users').select('id,tenant_id,role').eq('id', identity.data.user.id).single();
  if (profile.error || !profile.data) redirect('/auth/login');
  const user = profile.data;
  const views = suiteViews[product.slug];
  const view = typeof filters.view === 'string' && Object.hasOwn(views, filters.view) ? filters.view : 'overview';
  const isWorkflow = ['settings','controls','registers','returns','dispatch','freight','jobs','production','accounts','imports','builder'].includes(view);
  const [tenant, locations, progress] = await Promise.all([
    db.from('tenants').select('name,settings').eq('id', user.tenant_id).single(),
    product.slug === 'analytics' ?
      db.from('locations').select('id,name').eq('tenant_id', user.tenant_id).eq('is_active', true).order('name') :
      Promise.resolve({ data: [], error: null }),
    isWorkflow ? db.rpc('suite_setup_progress', { p_product: product.slug }) : { data: null },
  ]);
  const workspace = record(tenant);
  const currency = String(workspace?.settings?.currency ?? 'USD').toUpperCase();
  const warehouses = rows(locations);
  const warehouse = warehouses.find(item => item.id === filters.warehouse)?.id;
  const days = reportPeriods.find(day => String(day) === filters.days) ?? 30;
  const job = typeof filters.job === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(filters.job) ? filters.job : undefined;

  return <div className="min-w-0 space-y-4 sm:space-y-5">
    <div className="flex flex-wrap items-center gap-x-4">
      <Link href="/suite-workspace" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Back to Invexiqs Suite</Link>
      <HarborlineDemoLink />
      {product.slug === 'commerce' && demoSessionExpiry(identity.data.user) &&
        <Link href="/portal" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Open Sample Buyer Portal</Link>}
    </div>
    <PageHeader product={product.slug} title={product.name} description={product.description} />
    <nav aria-label={`${product.name} sections`} className="flex flex-wrap gap-1.5 rounded-lg border bg-card p-1.5">
      {Object.entries(views).map(([id, title]) => <Link key={id} href={suiteReportHref(product.slug, id, days, warehouse)}
        aria-current={id === view ? 'page' : undefined}
        className={cn('inline-flex min-h-10 items-center rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
          id === view ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}>
        {title}
      </Link>)}
    </nav>
    {!isWorkflow && <ReportFilters key={`${view}:${days}:${warehouse ?? ''}`} product={product.slug} view={view} days={days}
      warehouse={warehouse} warehouses={product.slug === 'analytics' ? warehouses : undefined}
      note={product.slug === 'analytics' ? 'Today’s figures are in progress. Warehouse filters apply to inventory, inbound, counts, and floor work. Orders, shipments, and sales reservations cover the whole workspace.'
        : 'The period filters historical activity. Open work and current balances include older records.'} />}
    <ProductWorkspace db={db} slug={product.slug} tenantId={user.tenant_id} userId={user.id} admin={user.role === 'admin'}
      days={days} view={view} warehouse={warehouse} currency={currency} workspaceName={workspace?.name ?? 'Wholesale Storefront'} job={job} />
    {progress.data && <SuiteSetupGuide product={product.slug} progress={progress.data}
      scheduler={!!process.env.CRON_SECRET} email={!!process.env.RESEND_API_KEY && !!process.env.NOTIFICATION_API_KEY} />}
  </div>;
}

async function ProductWorkspace({ db, slug, tenantId, userId, admin, days, view, warehouse, currency, workspaceName, job }: Context) {
  if (slug === 'analytics') {
    if (view === 'builder') {
      const [reports, runs, products, locations] = await Promise.all([
        db.from('analytics_reports').select('*').eq('tenant_id', tenantId).eq('user_id', userId).order('name'),
        db.from('analytics_report_runs').select('id,report_id,run_date').eq('tenant_id', tenantId).eq('user_id', userId).order('run_date', { ascending: false }).limit(30),
        db.from('products').select('id,sku,name').eq('tenant_id', tenantId).order('sku'),
        db.from('locations').select('id,name').eq('tenant_id', tenantId).order('name'),
      ]);
      return <ReportBuilder reports={rows(reports)} runs={rows(runs)} locations={rows(locations)} tenantId={tenantId} userId={userId}
        products={rows(products).map(item => ({ id: item.id, name: `${item.sku} · ${item.name}` }))} />;
    }
    const performance = report<AnalyticsReport>(db, slug, days, warehouse);
    if (view !== 'dashboards') return <AnalyticsPerformance key={`${view}:${days}:${warehouse ?? ''}`} report={await performance} view={view} days={days} warehouse={warehouse} />;
    const [dashboards, current, preferences, exports] = await Promise.all([
      db.from('analytics_dashboards').select('id,name,metrics').eq('tenant_id', tenantId).eq('user_id', userId).order('name'),
      performance,
      db.from('analytics_digest_preferences').select('cadence,email_delivery,csv_export').eq('tenant_id', tenantId).eq('user_id', userId).maybeSingle(),
      db.from('analytics_digest_history').select('report_date,export_id').eq('tenant_id', tenantId).eq('user_id', userId)
        .eq('csv_export', true).order('report_date', { ascending: false }).limit(30),
    ]);
    return <AnalyticsWorkspace tenantId={tenantId} userId={userId} dashboards={rows(dashboards)} metrics={current.metrics}
      scope={{
        days, currency:current.currency, previous:current.previous,
        start:current.start,end:current.end,previous_start:current.previous_start,previous_end:current.previous_end,
        warehouseId:warehouse,warehouseName:current.warehouses.find(row => row.warehouse_id===warehouse)?.warehouse_name,
      }} preference={record(preferences)} exports={rows(exports)} />;
  }

  if (slug === 'purchasing') {
    if (view === 'controls') {
      const [steps, purchases, invoices, pending] = await Promise.all([
        db.from('purchase_approval_templates').select('label,approver_role,minimum_amount').eq('tenant_id', tenantId).order('step'),
        db.from('purchase_orders').select('id,po_number,supplier:suppliers(name),lines:po_lines(id,quantity_received,unit_cost,product:products(sku))')
          .eq('tenant_id', tenantId).in('status', ['sent','partial','received']).order('created_at', { ascending: false }).limit(100),
        db.from('supplier_invoices').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(50),
        db.from('purchase_orders').select('id,po_number,approval_round,approval_steps:purchase_approval_steps(round,step,label,approver_role,decision)')
          .eq('tenant_id', tenantId).eq('status', 'pending_approval').limit(50),
      ]);
      return <PurchaseControls admin={admin} steps={rows(steps)} invoices={rows(invoices)} pending={rows(pending)}
        purchases={rows(purchases).map(po => ({ ...po, supplier: relationship(po.supplier)?.name ?? 'Supplier',
          lines: po.lines.map(line => ({ ...line, sku: relationship(line.product)?.sku ?? 'Item' })) }))} />;
    }
    if (view !== 'settings') return <PurchasingPerformance key={view} report={await report<PurchasingReport>(db, slug, days)} view={view} currency={currency} />;
    const [rules, suppliers] = await Promise.all([
      db.from('purchase_approval_rules').select('admin_threshold,separate_approver').eq('tenant_id', tenantId).maybeSingle(),
      db.from('suppliers').select('id,name').eq('tenant_id', tenantId).eq('is_archived', false).not('email', 'is', null).order('name'),
    ]);
    return <PurchasingWorkspace rules={record(rules)} suppliers={rows(suppliers)} admin={admin} />;
  }

  if (slug === 'commerce') {
    if (view === 'overview') return <CommercePerformance report={await report<CommerceReport>(db, slug, days)} view={view} currency={currency} />;
    const customersQuery = db.from('customers').select('id,name').eq('tenant_id', tenantId).eq('is_archived', false).order('name');
    const productsQuery = db.from('products').select('id,name,sku').eq('tenant_id', tenantId).eq('is_archived', false).order('name');
    if (view === 'accounts') {
      const [customers, products, terms, shipped, invoices, returns] = await Promise.all([
        customersQuery, productsQuery,
        db.from('commerce_account_terms').select('customer_id,net_days').eq('tenant_id', tenantId),
        db.from('sales_orders').select('id,order_number').eq('tenant_id', tenantId).eq('status','shipped').like('order_number','WEB-%')
          .order('created_at', { ascending: false }).limit(100),
        db.rpc('commerce_invoices_for_workspace'),
        db.from('commerce_return_requests').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(100),
      ]);
      return <CommerceAccountWorkspace customers={rows(customers)} products={rows(products).map(productOption)} terms={rows(terms)}
        invoices={rows(invoices)} returns={rows(returns)} orders={rows(shipped).map(order => ({ id: order.id, name: order.order_number }))} admin={admin} />;
    }
    if (view === 'imports') {
      const [products, connections, imports, accounts, mappings, jobs] = await Promise.all([
        productsQuery,
        db.from('woocommerce_connections').select('id,name,enabled').eq('tenant_id', tenantId).order('created_at', { ascending: false }),
        db.from('woocommerce_imports').select('connection_id,external_id,order_id,error,order:sales_orders(order_number)').eq('tenant_id', tenantId)
          .order('updated_at', { ascending: false }).limit(100),
        db.from('woocommerce_sync_accounts').select('connection_id,base_url,publish_stock,publish_fulfillment').eq('tenant_id', tenantId),
        db.from('woocommerce_stock_mappings').select('connection_id,product_id,remote_product,remote_variation').eq('tenant_id', tenantId),
        db.from('woocommerce_outbound_jobs').select('connection_id,kind,resource_id,state,failure').eq('tenant_id', tenantId)
          .order('updated_at', { ascending: false }).limit(30),
      ]);
      const choices = rows(products).map(productOption);
      return <div className="space-y-4">
        <CommerceWorkspace tenantId={tenantId} admin={admin} workspaceName={workspaceName} currency={currency} section="imports"
          store={null} customers={[]} products={choices} published={[]} prices={[]} connections={rows(connections)}
          imports={rows(imports).map(item => ({ ...item, order_number: relationship(item.order)?.order_number }))} />
        <WooWriteback connections={rows(connections).filter(item => item.enabled)} products={choices} accounts={rows(accounts)}
          mappings={rows(mappings)} jobs={rows(jobs)} admin={admin} />
      </div>;
    }
    const [performance, store, customers, products, catalog, prices] = await Promise.all([
      report<CommerceReport>(db, slug, days),
      db.from('commerce_storefronts').select('name,curated').eq('tenant_id', tenantId).maybeSingle(),
      customersQuery, productsQuery,
      db.from('commerce_catalog_products').select('product_id').eq('tenant_id', tenantId),
      db.from('commerce_volume_prices').select('customer_id,product_id,minimum_quantity,unit_price').eq('tenant_id', tenantId).order('minimum_quantity'),
    ]);
    return <div className="space-y-4">
      <CommercePerformance report={performance} view={view} currency={currency} />
      <CommerceWorkspace tenantId={tenantId} admin={admin} workspaceName={workspaceName} currency={currency}
        section="catalog" store={record(store)} customers={rows(customers)} products={rows(products).map(productOption)}
        published={rows(catalog)} prices={rows(prices)} connections={[]} imports={[]} />
    </div>;
  }

  const locationsQuery = db.from('locations').select('id,name').eq('tenant_id', tenantId).eq('is_active', true).order('name');
  if (slug === 'manufacturing') {
    if (view !== 'jobs' && view !== 'production') {
      return <ManufacturingPerformance key={view} report={await report<ManufacturingReport>(db, slug, days)} view={view} days={days} currency={currency} />;
    }
    const kitQuery = db.from('kits').select('id,name,product_id').eq('tenant_id', tenantId).eq('is_active', true).order('name');
    if (view === 'production') {
      const jobQuery = db.from('production_jobs')
        .select('id,job_number,kit_id,quantity,due_date,status,bom_revision_id,work_center_id,scheduled_start,scheduled_end,produced_quantity,scrapped_quantity,rework_quantity,material_cost,labor_cost,overhead_cost')
        .eq('tenant_id', tenantId).not('bom_revision_id', 'is', null);
      const [kits, locations, products, centers, revisions, jobs, runs, repairs] = await Promise.all([
        kitQuery, locationsQuery,
        db.from('products').select('id,sku,name').eq('tenant_id', tenantId).eq('is_archived',false).eq('is_serial_tracked',false).order('sku'),
        db.from('manufacturing_work_centers').select('id,name,code,location_id,active').eq('tenant_id', tenantId).order('name'),
        db.from('manufacturing_bom_revisions').select('id,kit_id,revision,label,exploded').eq('tenant_id', tenantId).order('released_at', { ascending: false }),
        job ? jobQuery.eq('id', job) : jobQuery.order('created_at', { ascending: false }).limit(100),
        db.from('manufacturing_runs').select('id,job_id,good,scrap,rework,material_cost,labor_cost,overhead_cost,consumption')
          .eq('tenant_id', tenantId).order('posted_at', { ascending: false }).limit(100),
        db.from('manufacturing_rework').select('id,job_id,quantity,resolved_at,repaired,scrapped').eq('tenant_id', tenantId).is('resolved_at',null),
      ]);
      return <div className="space-y-4">
        {job && <Link href={suiteReportHref(slug, 'production', days)} className="text-sm font-medium text-primary underline">See All Production Runs</Link>}
        <ProductionControlWorkspace kits={rows(kits)} locations={rows(locations)} centers={rows(centers)} revisions={rows(revisions)}
          jobs={rows(jobs)} runs={rows(runs)} repairs={rows(repairs)} products={rows(products).map(productOption)} currency={currency} />
      </div>;
    }
    const jobQuery = db.from('production_jobs').select('id,job_number,kit_id,quantity,due_date,status,bom,material_cost,labor_cost,overhead_cost,notes,lot:lots(lot_number)')
      .eq('tenant_id', tenantId).is('bom_revision_id', null);
    const [kits, jobs] = await Promise.all([
      kitQuery, job ? jobQuery.eq('id', job) : jobQuery.order('created_at', { ascending: false }).limit(100),
    ]);
    return <div className="space-y-4">
      {job && <Link href={suiteReportHref(slug, 'jobs', days)} className="text-sm font-medium text-primary underline">See All Work Orders</Link>}
      <ManufacturingWorkspace kits={rows(kits)} jobs={rows(jobs).map(item => ({ ...item, lot: relationship(item.lot) }))} currency={currency} />
    </div>;
  }

  if (slug === 'shipping') {
    if (view === 'freight') {
      const [loads, carriers, quotes, bookings, deliveries] = await Promise.all([
        db.from('freight_loads').select('id,load_number,equipment,status,destination,carrier,planned_pickup,tracking_reference').eq('tenant_id', tenantId)
          .order('planned_pickup', { ascending: false }).limit(100),
        db.from('freight_ltl_carriers').select('id,name,test_mode').eq('tenant_id', tenantId).order('name'),
        db.from('freight_ltl_quotes').select('id,load_id,carrier_id,carrier_name,service_name,amount,currency,delivery_days,expires_at')
          .eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(150),
        db.from('freight_ltl_bookings').select('load_id,quote_id,status,confirmation,pro_number,provider_shipment_id,error,created_at').eq('tenant_id', tenantId),
        db.from('freight_proof_of_delivery').select('load_id,signed_by,delivered_at,carrier_reference,document_id').eq('tenant_id', tenantId),
      ]);
      return <FreightServiceWorkspace loads={rows(loads)} carriers={rows(carriers)} quotes={rows(quotes)}
        bookings={rows(bookings)} deliveries={rows(deliveries)} admin={admin} tenantId={tenantId} userId={userId} asOf={Date.now()} />;
    }
    if (view !== 'dispatch') return <ShippingPerformance key={view} report={await report<ShippingReport>(db, slug, days)} view={view} currency={currency} />;
    const [rules, loads, shipments, orders, locations] = await Promise.all([
      db.from('shipping_routing_rules').select('*').eq('tenant_id', tenantId).order('priority'),
      db.from('freight_loads').select('*,freight_load_shipments(shipment_id),freight_load_orders(order_id)').eq('tenant_id', tenantId).order('planned_pickup', { ascending: false }).limit(100),
      db.from('shipments').select('id,tracking_number,order:sales_orders(order_number)').eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(200),
      db.from('sales_orders').select('id,order_number,status').eq('tenant_id', tenantId).in('status', ['confirmed', 'picking', 'shipped']).order('created_at', { ascending: false }).limit(200),
      locationsQuery,
    ]);
    const assigned = new Set(rows(loads).flatMap(load => load.freight_load_orders.map((order: { order_id: string }) => order.order_id)));
    const availableOrders = rows(orders).filter(order => order.status !== 'shipped' || assigned.has(order.id));
    return <ShippingWorkspace tenantId={tenantId} rules={rows(rules)} loads={rows(loads)} locations={rows(locations)} currency={currency}
      orders={availableOrders.map(order => ({ id: order.id, name: order.order_number }))}
      shipments={rows(shipments).map(row => ({ id: row.id, name: [relationship(row.order)?.order_number, row.tracking_number, row.id.slice(0, 8)].filter(Boolean).join(' · ') }))} />;
  }

  if (view === 'returns') {
    const [registers, open, staff, assignments, sales, returns, settlements, products] = await Promise.all([
      db.from('pos_registers').select('id,name').eq('tenant_id', tenantId).order('name'),
      db.from('pos_register_shifts').select('id,register_id').eq('tenant_id', tenantId).is('closed_at', null),
      db.from('users').select('id,full_name,email').eq('tenant_id', tenantId).eq('is_active', true).eq('role','staff').neq('access_level','scanner_only').order('full_name'),
      db.from('pos_register_operators').select('register_id,user_id').eq('tenant_id', tenantId),
      db.from('pos_sales').select('id,request_id,payment_method,total,created_at,order:sales_orders(order_number)').eq('tenant_id', tenantId).not('shift_id','is',null)
        .order('created_at', { ascending: false }).limit(100),
      db.from('pos_sale_returns').select('id,payment_method,amount,status,replacement_sale_id').eq('tenant_id', tenantId)
        .eq('status','refund_due').order('created_at', { ascending: false }).limit(100),
      db.rpc('pos_reconciliation'),
      db.from('products').select('id,name,sku').eq('tenant_id', tenantId).eq('is_archived',false).eq('is_serial_tracked',false).order('sku'),
    ]);
    const registerNames = new Map(rows(registers).map(register => [register.id, register.name]));
    return <PosServiceWorkspace registers={rows(registers)} staff={rows(staff).map(person => ({ id: person.id, name: person.full_name || person.email }))}
      assignments={rows(assignments)} returns={rows(returns)} settlements={rows(settlements)} admin={admin} currency={currency}
      sales={rows(sales).map(sale => ({ id: sale.id, name: `${relationship(sale.order)?.order_number ?? `POS-${sale.request_id}`} · ${sale.payment_method.toUpperCase()}` }))}
      products={rows(products).map(productOption)}
      openShifts={rows(open).map(shift => ({ id: shift.id, name: registerNames.get(shift.register_id) ?? 'Register' }))} />;
  }
  if (view !== 'registers') return <POSPerformance key={view} report={await report<POSReport>(db, slug, days)} view={view} currency={currency} />;
  const [registers, open, closed, terminals, pending, locations] = await Promise.all([
    db.from('pos_registers').select('id,name,location_id,is_active').eq('tenant_id', tenantId).order('name'),
    db.from('pos_register_shifts').select('id,register_id,opened_at,closed_at,opening_cash,counted_cash,expected_cash,variance').eq('tenant_id', tenantId).is('closed_at', null),
    db.from('pos_register_shifts').select('id,register_id,opened_at,closed_at,opening_cash,counted_cash,expected_cash,variance').eq('tenant_id', tenantId).not('closed_at', 'is', null).order('closed_at', { ascending: false }).limit(50),
    db.rpc('pos_register_terminal_state'),
    db.from('pos_card_attempts').select('id,register_id,status,failure,created_at').eq('tenant_id', tenantId).in('status', ['pending', 'paid', 'paid_review', 'refund_pending']).order('created_at', { ascending: false }),
    locationsQuery,
  ]);
  return <POSWorkspace registers={rows(registers)} shifts={[...rows(open), ...rows(closed)]} terminals={rows(terminals)}
    attempts={rows(pending)} locations={rows(locations)} admin={admin} currency={currency} />;
}

function relationship<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}

function productOption(product: { id: string; sku: string; name: string }) {
  return { id: product.id, name: `${product.sku} · ${product.name}` };
}
