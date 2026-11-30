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
  const [tenant, locations] = await Promise.all([
    db.from('tenants').select('name,settings').eq('id', user.tenant_id).single(),
    product.slug === 'analytics' ?
      db.from('locations').select('id,name').eq('tenant_id', user.tenant_id).eq('is_active', true).order('name') :
      Promise.resolve({ data: [], error: null }),
  ]);
  const workspace = record(tenant);
  const currency = String(workspace?.settings?.currency ?? 'USD').toUpperCase();
  const warehouses = rows(locations);
  const warehouse = warehouses.find(item => item.id === filters.warehouse)?.id;
  const days = reportPeriods.find(day => String(day) === filters.days) ?? 30;
  const views = suiteViews[product.slug];
  const view = typeof filters.view === 'string' && Object.hasOwn(views, filters.view) ? filters.view : 'overview';
  const job = typeof filters.job === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(filters.job) ? filters.job : undefined;
  const isSettings = ['settings','registers','dispatch','jobs','imports'].includes(view);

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
    {!isSettings && <ReportFilters key={`${view}:${days}:${warehouse ?? ''}`} product={product.slug} view={view} days={days}
      warehouse={warehouse} warehouses={product.slug === 'analytics' ? warehouses : undefined}
      note={product.slug === 'analytics' ? 'Today’s figures are in progress. Warehouse filters apply to inventory, inbound, counts, and floor work. Orders and shipments cover the whole workspace.'
        : 'The period filters historical activity. Open work and current balances include older records.'} />}
    <ProductWorkspace db={db} slug={product.slug} tenantId={user.tenant_id} userId={user.id} admin={user.role === 'admin'}
      days={days} view={view} warehouse={warehouse} currency={currency} workspaceName={workspace?.name ?? 'Wholesale Storefront'} job={job} />
  </div>;
}

async function ProductWorkspace({ db, slug, tenantId, userId, admin, days, view, warehouse, currency, workspaceName, job }: Context) {
  if (slug === 'analytics') {
    const performance = report<AnalyticsReport>(db, slug, days, warehouse);
    if (view !== 'dashboards') return <AnalyticsPerformance key={view} report={await performance} view={view} days={days} warehouse={warehouse} />;
    const [dashboards, current, preferences, exports] = await Promise.all([
      db.from('analytics_dashboards').select('id,name,metrics').eq('tenant_id', tenantId).eq('user_id', userId).order('name'),
      performance,
      db.from('analytics_digest_preferences').select('cadence,email_delivery,csv_export').eq('tenant_id', tenantId).eq('user_id', userId).maybeSingle(),
      db.from('analytics_digest_history').select('report_date,export_id').eq('tenant_id', tenantId).eq('user_id', userId)
        .eq('csv_export', true).order('report_date', { ascending: false }).limit(30),
    ]);
    return <AnalyticsWorkspace tenantId={tenantId} userId={userId} dashboards={rows(dashboards)} metrics={current.metrics}
      currency={current.currency} preference={record(preferences)} exports={rows(exports)} />;
  }

  if (slug === 'purchasing') {
    if (view !== 'settings') return <PurchasingPerformance key={view} report={await report<PurchasingReport>(db, slug, days)} view={view} currency={currency} />;
    const [rules, suppliers] = await Promise.all([
      db.from('purchase_approval_rules').select('admin_threshold,separate_approver').eq('tenant_id', tenantId).maybeSingle(),
      db.from('suppliers').select('id,name').eq('tenant_id', tenantId).eq('is_archived', false).not('email', 'is', null).order('name'),
    ]);
    return <PurchasingWorkspace rules={record(rules)} suppliers={rows(suppliers)} admin={admin} />;
  }

  if (slug === 'commerce') {
    if (view === 'overview') return <CommercePerformance report={await report<CommerceReport>(db, slug, days)} view={view} currency={currency} />;
    const inCatalog = view === 'catalog';
    const [performance, store, customers, products, catalog, prices, connections, imports] = await Promise.all([
      inCatalog ? report<CommerceReport>(db, slug, days) : null,
      inCatalog ? db.from('commerce_storefronts').select('name,curated').eq('tenant_id', tenantId).maybeSingle() : { data: null, error: null },
      inCatalog ? db.from('customers').select('id,name').eq('tenant_id', tenantId).eq('is_archived', false).order('name') : { data: [], error: null },
      inCatalog ? db.from('products').select('id,name,sku').eq('tenant_id', tenantId).eq('is_archived', false).order('name') : { data: [], error: null },
      inCatalog ? db.from('commerce_catalog_products').select('product_id').eq('tenant_id', tenantId) : { data: [], error: null },
      inCatalog ? db.from('commerce_volume_prices').select('customer_id,product_id,minimum_quantity,unit_price').eq('tenant_id', tenantId).order('minimum_quantity') : { data: [], error: null },
      !inCatalog ? db.from('woocommerce_connections').select('id,name,enabled').eq('tenant_id', tenantId).order('created_at', { ascending: false }) : { data: [], error: null },
      !inCatalog ? db.from('woocommerce_imports').select('connection_id,external_id,order_id,error').eq('tenant_id', tenantId).order('updated_at', { ascending: false }).limit(100) : { data: [], error: null },
    ]);
    return <div className="space-y-4">
      {performance && <CommercePerformance report={performance} view={view} currency={currency} />}
      <CommerceWorkspace key={view} tenantId={tenantId} admin={admin} workspaceName={workspaceName} currency={currency}
        section={inCatalog ? 'catalog' : 'imports'} store={record(store)} customers={rows(customers)}
        products={rows(products).map(p => ({ id: p.id, name: `${p.name} · ${p.sku}` }))}
        published={rows(catalog)} prices={rows(prices)} connections={rows(connections)} imports={rows(imports)} />
    </div>;
  }

  if (slug === 'manufacturing') {
    if (view !== 'jobs') return <ManufacturingPerformance key={view} report={await report<ManufacturingReport>(db, slug, days)} view={view} days={days} currency={currency} />;
    const jobQuery = db.from('production_jobs').select('id,job_number,kit_id,quantity,due_date,status,bom,material_cost,labor_cost,overhead_cost,notes,lot:lots(lot_number)').eq('tenant_id', tenantId);
    const [kits, jobs] = await Promise.all([
      db.from('kits').select('id,name').eq('tenant_id', tenantId).eq('is_active', true).order('name'),
      job ? jobQuery.eq('id', job) : jobQuery.order('created_at', { ascending: false }).limit(100),
    ]);
    return <div className="space-y-4">
      {job && <Link href={suiteReportHref(slug, 'jobs', days)} className="text-sm font-medium text-primary underline">See All Work Orders</Link>}
      <ManufacturingWorkspace kits={rows(kits)} jobs={rows(jobs).map(record => ({ ...record, lot: relationship(record.lot) }))} currency={currency} />
    </div>;
  }

  const locationsQuery = db.from('locations').select('id,name').eq('tenant_id', tenantId).eq('is_active', true).order('name');
  if (slug === 'shipping') {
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
