import type { AnalyticsSlice } from './analytics-explorer';
import type { SuiteProductId } from './product-suite';

export const reportPeriods = [7, 30, 90] as const;
export type ReportPeriod = typeof reportPeriods[number];
export type ReportValues = Record<string, number | null>;

export const suiteViews = {
  analytics: { overview: 'Overview', inventory: 'Inventory', fulfillment: 'Fulfillment', inbound: 'Inbound', floor: 'Counts & Labor', dashboards: 'Saved Dashboards', builder: 'Report Builder' },
  purchasing: { overview: 'Buying Queue', suppliers: 'Supplier Performance', receiving: 'Receiving Issues', controls: 'Approvals & Invoices', settings: 'Supplier Portal & Settings' },
  commerce: { overview: 'Channel Orders', catalog: 'Storefront & Pricing', accounts: 'Wholesale Accounts', imports: 'Store Integrations' },
  pos: { overview: 'Sales & Cash', receipts: 'Transactions', registers: 'Registers & Shifts', returns: 'Returns & Reconciliation' },
  shipping: { overview: 'Carrier Performance', exceptions: 'Tracking Exceptions', dispatch: 'Freight & Routing', freight: 'Quotes & Documents' },
  manufacturing: { overview: 'Production Schedule', materials: 'Material Planning', costs: 'Production Costs', jobs: 'Manage Work Orders', production: 'BOMs & Runs' },
} satisfies Record<SuiteProductId, Record<string, string>>;

export function suiteReportHref(product: SuiteProductId, view: string, days: ReportPeriod = 30, warehouse?: string) {
  const query = new URLSearchParams();
  if (view !== 'overview') query.set('view', view);
  if (days !== 30) query.set('days', String(days));
  if (warehouse) query.set('warehouse', warehouse);
  const suffix = query.toString();
  return `/suite-workspace/${product}${suffix ? `?${suffix}` : ''}`;
}

type Format = 'number' | 'money' | 'percent' | 'hours' | 'minutes';
export type Metric = { id: string; label: string; description: string; format?: Format; href?: string; issue?: boolean };

export const analyticsMetrics = {
  inventory: [
    { id: 'inventory_value', label: 'Inventory Value', format: 'money', description: 'On-hand units valued at their lot receipt cost.' },
    { id: 'units_in_stock', label: 'Units On Hand', description: 'Physical stock across lots, including restricted stock.' },
    { id: 'active_products', label: 'Active SKUs', description: 'Active products. A warehouse filter includes SKUs with stock or lot history there.' },
    { id: 'low_stock_skus', label: 'Low-stock SKUs', description: 'SKUs with usable stock at or below their reorder threshold.', issue: true },
    { id: 'stockout_skus', label: 'Out-of-stock SKUs', description: 'Active SKUs with zero usable units.', issue: true },
    { id: 'restricted_units', label: 'Restricted Units', description: 'Units in expired, held, recalled, or unassigned stock, or tied to archived products.', issue: true },
    { id: 'expiring_units', label: 'Units Expiring in 30 Days', description: 'Usable units with an expiration date in the next 30 days.', issue: true },
    { id: 'committed_units', label: 'Reserved Units', description: 'Units committed to sales orders across the workspace.', href: '/ship' },
  ],
  fulfillment: [
    { id: 'orders_received', label: 'Sales Orders Received', description: 'Orders created in the period, excluding drafts and cancellations.' },
    { id: 'order_value', label: 'Order Merchandise Value', format: 'money', description: 'Ordered quantity × line price for orders received in the period.' },
    { id: 'orders_shipped', label: 'Orders Fully Shipped', description: 'Orders with a completed warehouse shipment date in the period.' },
    { id: 'shipments_posted', label: 'Shipment Records', description: 'Posted shipments, including split shipments.' },
    { id: 'units_shipped', label: 'Units Shipped', description: 'Units on posted shipment lines.' },
    { id: 'fill_rate', label: 'Unit Fill Rate', format: 'percent', description: 'Units shipped to date ÷ units ordered for the period’s warehouse orders.' },
    { id: 'shipment_hours', label: 'Time to First Shipment', format: 'hours', description: 'Average hours from order creation to first posted shipment in the period.' },
    { id: 'shipped_on_time', label: 'Shipped Within 2 Days', format: 'percent', description: 'Share of fully shipped orders whose ship date was within two calendar days of creation.' },
    { id: 'open_orders', label: 'Open Sales Orders', description: 'Confirmed orders and orders currently being picked.' },
    { id: 'open_order_units', label: 'Units Awaiting Shipment', description: 'Unshipped quantities on open sales orders.' },
    { id: 'aging_orders', label: 'Orders Older Than 48 Hours', description: 'Confirmed or picking orders created more than 48 hours ago.', issue: true },
    { id: 'carrier_exceptions', label: 'Carrier Exceptions', description: 'Current tracking issues reported at order or carton level.', href: '/delivery-exceptions', issue: true },
  ],
  inbound: [
    { id: 'purchase_order_value', label: 'PO Value Ordered', format: 'money', description: 'Value of approved, sent, partial, or received POs dated in the period.' },
    { id: 'units_received', label: 'Stock Received', description: 'Units on positive receipt movements in the period.' },
    { id: 'receiving_damaged', label: 'Units Reported Damaged', description: 'Damaged units recorded during PO receiving in the period.', issue: true },
    { id: 'late_purchase_orders', label: 'Late Purchase Orders', description: 'Approved, sent, or partial orders past due with units still outstanding.', issue: true },
    { id: 'purchase_orders_open', label: 'Open Purchase Orders', description: 'Approved, sent, or partially received purchase orders.' },
    { id: 'units_on_order', label: 'Supplier Units Outstanding', description: 'Remaining units on approved, sent, and partial purchase orders.' },
    { id: 'purchase_approvals', label: 'POs Awaiting Approval', description: 'Purchase orders submitted for approval.', issue: true },
  ],
  floor: [
    { id: 'counts_approved', label: 'Counts Approved', description: 'Physical and cycle count documents approved in the period.' },
    { id: 'count_accuracy', label: 'Count Line Accuracy', format: 'percent', description: 'Exact-match lines ÷ counted lines on approved documents.' },
    { id: 'count_variance_units', label: 'Absolute Count Variance', description: 'Sum of unit differences on approved count lines, regardless of direction.' },
    { id: 'overdue_counts', label: 'Overdue Counts', description: 'Open count documents past their scheduled date.', issue: true },
    { id: 'awaiting_review', label: 'Counts Awaiting Review', description: 'Submitted count documents awaiting supervisor review.', issue: true },
    { id: 'tasks_completed', label: 'Floor Tasks Completed', description: 'Scanner tasks completed in the period.' },
    { id: 'task_minutes', label: 'Average Active Task Time', format: 'minutes', description: 'Minutes from start to completion for tasks with both timestamps.' },
    { id: 'open_tasks', label: 'Open Floor Tasks', description: 'Pending, assigned, or in-progress scanner tasks.' },
    { id: 'open_picks', label: 'Open Pick Tasks', description: 'Picking tasks awaiting completion.' },
    { id: 'aging_putaway', label: 'Putaway Older Than 24 Hours', description: 'Open putaway tasks created more than 24 hours ago.', issue: true },
  ],
} satisfies Record<string, Metric[]>;

export const allAnalyticsMetrics: Metric[] = Object.values(analyticsMetrics).flat();

export type TrendDay = { day: string; orders: number; shipments: number; shipped_units: number; received_units: number; tasks: number; counts: number };
export type InventoryRow = { id: string; sku: string; name: string; threshold: number; on_hand: number; usable: number; value: number; expiring: number; restricted: number; state: string };
export type BacklogRow = { id: string; order_number: string; customer: string; status: string; remaining: number; hours: number; value: number };
export type InboundRow = { id: string; po_number: string; supplier: string; status: string; expected_date: string | null; remaining: number };
export type CountRow = { id: string; count_number: string; status: string; planned_date: string | null; checked: number; variance: number };
export type TaskRow = { id: string; title: string; task_type: string; status: string; priority: number; hours: number };
export type WarehouseRow = { warehouse_id: string | null; warehouse_name: string; stock_units: number; stock_value: number; unavailable_units: number; stocked_skus: number; open_picks: number; overdue_counts: number };

export type AnalyticsReport = {
  start: string; end: string; previous_start: string; previous_end: string; time_zone: string; currency: string;
  metrics: ReportValues; previous: ReportValues; trend: TrendDay[]; prior_trend: TrendDay[];
  stock_mix: AnalyticsSlice[]; order_aging: AnalyticsSlice[]; inbound_by_supplier: AnalyticsSlice[]; task_mix: AnalyticsSlice[];
  inventory: InventoryRow[]; backlog: BacklogRow[]; inbound: InboundRow[]; counts: CountRow[]; tasks: TaskRow[];
  warehouses: WarehouseRow[];
};

export type PurchaseQueueRow = InboundRow & {
  created_at: string; warehouse: string; commitment: number; received: number; ordered: number; priority: string;
};
export type SupplierReportRow = {
  supplier_id: string; supplier_name: string; po_count: number; ordered_units: number; delivered_units: number;
  damaged_units: number; usable_units: number; overdue_pos: number; overdue_units: number;
  timed_completions: number; on_time_completions: number; unknown_completions: number; shortage_reports: number;
  late_orders: { id: string; number: string; due: string; open: number }[];
};
export type ReceiptIssue = {
  po_id: string; po_number: string; created_at: string; po_line_id: string; request_id: string; usable_quantity: number;
  damaged_quantity: number; remaining_quantity: number; confirmed_shortage: boolean; lot: string; sku: string;
};
export type PurchasingReport = { metrics: ReportValues; queue: PurchaseQueueRow[]; queue_total: number; suppliers: SupplierReportRow[]; receiving: ReceiptIssue[] };

export type CommerceOrder = {
  id: string; order_number: string; status: string; created_at: string; customer: string; channel: string; value: number; remaining: number;
};
export type CatalogReportRow = { id: string; sku: string; name: string; price: number; sellable: number; tiers: number };
export type ChannelReportRow = { channel: string; orders: number; open_orders: number; buyers: number; value: number };
export type CommerceReport = {
  metrics: ReportValues; channels: ChannelReportRow[]; catalog: CatalogReportRow[]; orders: CommerceOrder[]; order_total: number;
};
export type Drawer = { id: string; register_id: string; register_name: string; opened_at: string; opening_cash: number; expected: number; transactions: number };
export type RegisterReportRow = { register_id: string | null; register_name: string; warehouse: string; transactions: number; net_sales: number; cash: number; card: number };
export type POSReceipt = { id: string; order_id: string; order_number: string | null; register_name: string; total: number; tax: number; tendered: number; change: number; payment_method: string; created_at: string };
export type POSReport = {
  metrics: ReportValues; drawers: Drawer[]; registers: RegisterReportRow[]; products: { sku: string; name: string; units: number }[];
  receipts: POSReceipt[];
};

export type CarrierReportRow = { carrier: string; orders: number; delivered: number; in_transit: number; missing_tracking: number; exceptions: number; recorded_cost: number | null };
export type CarrierException = { source_kind: string; source_id: string; order_id: string; order_number: string; carton_number: string | null; tracking_number: string | null; delivery_status: string; updated_at: string | null; followup_id: string | null; followup_resolved_at: string | null };
export type ShippingReport = {
  metrics: ReportValues; carriers: CarrierReportRow[]; exceptions: CarrierException[];
  untracked: { id: string; order_number: string; carrier: string; ship_date: string }[];
};
export type MaterialRow = { product_id: string; sku: string; name: string; required: number; available: number; shortage: number; first_due: string };
export type ScheduledJob = {
  id: string; job_number: number; bom_revision_id: string | null; kit: string; work_center: string | null; remaining: number; status: string; due_date: string; problems: number;
  components: { sku: string; name: string; needed: number; projected_short: number }[];
};
export type ProductionCost = { kit_id: string; kit: string; jobs: number; units: number; material: number; labor: number; overhead: number; total_cost: number; unit_cost: number | null };
export type ManufacturingReport = { metrics: ReportValues; schedule: ScheduledJob[]; materials: MaterialRow[]; completed: ProductionCost[] };
