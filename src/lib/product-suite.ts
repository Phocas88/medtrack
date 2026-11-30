export const SUITE_ADD_ON_STATUS = 'Invexiqs WMS add-on';

export const suiteProducts = [
  {
    slug: 'purchasing', name: 'Purchasing', href: '/purchase-orders',
    description: 'Prioritize purchase approvals and overdue receipts, compare supplier performance, and investigate receiving discrepancies.',
    included: ['Purchase orders and replenishment recommendations', 'Supplier confirmation links and supplier-submitted shipment notices', 'Partial receiving and discrepancy review', 'Supplier scorecards with CSV export'],
    expansion: ['Buying queue with open commitments and receiving issues', 'Multi-step approvals, supplier accounts, and invoice matching'],
  },
  {
    slug: 'analytics', name: 'Analytics', href: '/analytics',
    description: 'Track 37 warehouse KPIs across inventory, inbound, fulfillment, counts, and labor. Compare periods and warehouses.',
    included: ['Daily exception view, operational dashboards, and inventory reporting', 'Cycle-count progress and CSV exports', 'Warehouse comparison and scheduled in-app exception digests'],
    expansion: ['Filterable performance reports, trends, and CSV exports', 'Custom movement reports, saved KPI dashboards, and scheduled CSVs'],
  },
  {
    slug: 'commerce', name: 'Commerce', href: '/customer-portal',
    description: 'Manage wholesale buying, channel order backlogs, live catalog availability, and customer pricing in one workspace.',
    included: ['Customer order portal and order history', 'Shopify order import and tracking updates'],
    expansion: ['Channel order and catalog availability reports', 'Wholesale pricing, reorders, net terms, invoices, and returns', 'WooCommerce stock and fulfillment sync'],
  },
  {
    slug: 'pos', name: 'POS', href: '/pos',
    description: 'Sell from warehouse stock at the counter, then review receipts, cash positions, and sales by register.',
    included: ['Cash checkout and inventory posting', 'Counter-sale receipts'],
    expansion: ['Register performance, receipt history, and drawer reconciliation', 'Cashier permissions, refunds, exchanges, and Stripe Terminal'],
  },
  {
    slug: 'shipping', name: 'Shipping', href: '/ship',
    description: 'Compare carrier performance, resolve tracking issues, and manage freight loads from planning through delivery.',
    included: ['Verified packing and tracked split shipments', 'Carrier labels and outbound pallet lookup', 'Order and carton delivery exception queue'],
    expansion: ['Carrier scorecards, tracking exceptions, and routing rules', 'Freight quotes, pickup booking, bills of lading, and delivery proof'],
  },
  {
    slug: 'manufacturing', name: 'Manufacturing', href: '/kitting',
    description: 'Schedule production, spot component shortages before a run, and measure actual material, labor, and overhead costs.',
    included: ['Kit definitions and component stock checks', 'Assembly posting and lot records'],
    expansion: ['Production schedule with per-job material readiness', 'Revision-controlled BOMs, work centers, production runs, and rework', 'Lot consumption and cost per finished unit'],
  },
] as const;

export type SuiteProduct = (typeof suiteProducts)[number];
export type SuiteProductId = SuiteProduct['slug'];

export function getSuiteProduct(slug: string): SuiteProduct | undefined {
  return suiteProducts.find(product => product.slug === slug);
}
