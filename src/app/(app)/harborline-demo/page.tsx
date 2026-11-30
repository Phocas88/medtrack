import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { ExitToMainPage } from '@/components/layout/demo-workspace-banner';
import { InvexiqsProductLogo } from '@/components/ui/invexiqs-product-logo';
import { PageHeader } from '@/components/ui/page-header';
import { harborlineDemoSlug, isHarborlineDemoAccount } from '@/lib/harborline-demo';
import { demoSessionExpiry } from '@/lib/demo-session';
import { suiteProducts, type SuiteProductId } from '@/lib/product-suite';
import { createClient } from '@/lib/supabase/server';

const addOnExamples = {
  purchasing: {
    example: 'Work the approval and overdue queues. Open a split receipt to check accepted units, damage, and the outstanding balance.',
    href: '/suite-workspace/purchasing?view=suppliers', action: 'Compare suppliers',
  },
  analytics: {
    example: 'Review inventory, fulfillment, receiving, count accuracy, and floor activity. Switch warehouses or change the date range to compare periods.',
    href: '/suite-workspace/analytics?view=fulfillment', action: 'Explore fulfillment KPIs',
  },
  commerce: {
    example: 'Compare wholesale, Shopify, and WooCommerce orders. See which products buyers can order, then set a customer quantity break.',
    href: '/suite-workspace/commerce?view=catalog', action: 'Review catalog and pricing',
  },
  pos: {
    example: 'Compare sales and cash drawers across two registers. Open a receipt and check its line items, or run a sample cash sale.',
    href: '/suite-workspace/pos?view=receipts', action: 'Inspect transactions',
  },
  shipping: {
    example: 'Compare carrier outcomes, find shipments missing tracking, and follow a returned carton. Open the dispatch board to inspect freight manifests.',
    href: '/suite-workspace/shipping?view=dispatch', action: 'Open the freight board',
  },
  manufacturing: {
    example: 'Open a work order to see projected component shortages and compare material, labor, and overhead costs on completed jobs.',
    href: '/suite-workspace/manufacturing?view=materials', action: 'Check material requirements',
  },
} satisfies Record<SuiteProductId, { example: string; href: string; action: string }>;

const warehouseScreens = [
  {
    title: 'Stock and locations',
    links: [
      ['Products', '/products'],
      ['Inventory overview', '/inventory-overview'],
      ['Lots and serials', '/lots'],
      ['Movements', '/movements'],
      ['Locations', '/locations'],
      ['Bins', '/bins'],
      ['Product matrix', '/product-matrix'],
      ['Units and parts', '/uom'],
      ['Slotting', '/slotting'],
    ],
  },
  {
    title: 'Receiving and floor work',
    links: [
      ['Purchase orders', '/purchase-orders'],
      ['Reorder', '/reorder'],
      ['Receive', '/receive'],
      ['Dock schedule', '/dock-scheduling'],
      ['Put-away', '/put-away'],
      ['Replenishment', '/replenishment'],
      ['Transfers', '/transfers'],
      ['Scanner management', '/scanner'],
      ['Handheld scanner', '/scan'],
      ['Task board', '/task-board'],
      ['Wave picking', '/wave-picking'],
    ],
  },
  {
    title: 'Fulfillment and quality',
    links: [
      ['Ship', '/ship'],
      ['Delivery exceptions', '/delivery-exceptions'],
      ['Returns', '/returns'],
      ['Quarantine', '/quarantine'],
      ['Expiration', '/expiration'],
      ['Recall monitor', '/recall-monitor'],
      ['Recall lookup', '/recall'],
      ['Warehouse follow-ups', '/warehouse-followups'],
    ],
  },
  {
    title: 'Customers and suppliers',
    links: [
      ['Customers', '/customers'],
      ['Suppliers', '/suppliers'],
      ['Customer pricing', '/pricing'],
      ['Promotions', '/promotions'],
      ['Services', '/services'],
      ['Supplier scorecards', '/supplier-scorecards'],
    ],
  },
  {
    title: 'Documents and traceability',
    links: [
      ['Documents', '/documents'],
      ['Compliance reports', '/compliance'],
      ['GS1 compliance', '/gs1-compliance'],
      ['DSCSA transactions', '/dscsa'],
      ['Prop 65 assessments', '/prop65'],
    ],
  },
  {
    title: 'Reports and activity',
    links: [
      ['Metrics', '/metrics'],
      ['Analytics', '/analytics'],
      ['Reports', '/reports'],
      ['ABC analysis', '/abc-analysis'],
      ['Cycle counts', '/cycle-counts'],
      ['Labor', '/labor'],
      ['Audit trail', '/audit'],
      ['Notifications', '/notifications'],
    ],
  },
] as const;

const textLink = 'inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2';

export default async function HarborlineDemoPage() {
  const db = await createClient();
  const { data: { user }, error } = await db.auth.getUser();
  if (error || !user) redirect('/auth/login?redirect=%2Fharborline-demo');
  const expiry = demoSessionExpiry(user);
  if (expiry && Date.parse(expiry) <= Date.now()) redirect('/demo?notice=expired');
  if (!expiry && !isHarborlineDemoAccount(user.email)) notFound();

  const { data: profile } = await db.from('users').select('tenant_id,role,is_active,access_level').eq('id', user.id).maybeSingle();
  const demoRole = expiry ? 'admin' : 'manager';
  if (!profile?.is_active || profile.role !== demoRole || profile.access_level === 'scanner_only') notFound();
  const tenantId = profile.tenant_id;
  const { data: workspace } = await db.from('tenants').select('slug').eq('id', tenantId).maybeSingle();
  if (workspace?.slug !== (expiry ? `public-demo-${user.id}` : harborlineDemoSlug)) notFound();

  const [warehouses, products, salesOrders, purchases, subscriptions, sampleReceipt] = await Promise.all([
    db.from('locations').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('is_active', true),
    db.from('products').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('is_archived', false),
    db.from('sales_orders').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId),
    db.from('purchase_orders').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId),
    db.rpc('list_suite_subscriptions'),
    db.from('purchase_orders').select('id').eq('tenant_id', tenantId).eq('po_number', 'HBR-DEMO-PO-PARTIAL').maybeSingle(),
  ]);
  const enabled = new Set((subscriptions.data ?? []).filter((item: { enabled: boolean }) => item.enabled).map((item: { product: string }) => item.product));
  const counts = [
    { label: 'Warehouses', count: warehouses.count },
    { label: 'Products', count: products.count },
    { label: 'Sales orders', count: salesOrders.count },
    { label: 'Purchase orders', count: purchases.count },
  ];

  return (
    <div className="space-y-7">
      <section aria-label="Harborline demo overview" className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
        <PageHeader title="Harborline Warehouse Demo"
          description="Follow sample orders across purchasing, inventory, and fulfillment. Changes you make are saved in the Harborline test workspace."
          actions={expiry ? undefined : <ExitToMainPage />} />
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {counts.map(({ label, count }) => (
            <div key={label} className="min-w-0 rounded-lg border bg-background px-3 py-2">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">{count?.toLocaleString('en-US') ?? '—'}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap gap-x-5">
          <Link href="/dashboard" className={textLink}>Open the order desk <ArrowRight aria-hidden size={16} /></Link>
          <Link href="/metrics" className={textLink}>See warehouse metrics <ArrowRight aria-hidden size={16} /></Link>
        </div>
      </section>

      <section aria-labelledby="harborline-addons-title" className="space-y-3">
        <h2 id="harborline-addons-title" className="text-xl font-semibold text-heading">Try the six add-ons</h2>
        {subscriptions.error && <p role="alert" className="text-sm text-destructive">Add-on availability is temporarily unavailable.</p>}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {suiteProducts.map(product => {
            const example = addOnExamples[product.slug];
            const receiptId = product.slug === 'purchasing' ? sampleReceipt.data?.id : null;
            return (
              <article key={product.slug} className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4">
                <h3><InvexiqsProductLogo product={product.slug} className="font-semibold dark:text-foreground" /></h3>
                <p className="flex-1 text-sm leading-relaxed text-muted-foreground">{example.example}</p>
                <div className="flex flex-wrap items-center gap-3">
                  {enabled.has(product.slug)
                    ? <Link href={'/suite-workspace/' + product.slug} className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">Open {product.name} <ArrowRight aria-hidden size={15} /></Link>
                    : <p className="min-h-11 py-2 text-sm text-muted-foreground">Add-on access unavailable</p>}
                  <Link href={receiptId ? `/purchase-orders?po=${receiptId}` : example.href} className={textLink}>{receiptId ? 'Open the sample receipt' : example.action}</Link>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="harborline-screens-title" className="space-y-3">
        <h2 id="harborline-screens-title" className="text-xl font-semibold text-heading">Browse warehouse screens</h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {warehouseScreens.map(({ title, links }) => (
            <details key={title} className="rounded-xl border bg-card px-4">
              <summary className="min-h-11 cursor-pointer py-3 font-semibold text-heading">{title}</summary>
              <ul className="flex flex-wrap gap-x-4 border-t py-2">
                {links.map(([label, href]) => <li key={href}><Link href={href} className={textLink}>{label}</Link></li>)}
              </ul>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
