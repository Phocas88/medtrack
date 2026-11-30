'use client';

import { useState } from 'react';
import { formatCurrency } from '@/lib/format';
import type { Metric, PurchasingReport } from '@/lib/suite-reports';
import { ReportKpis, ReportLink, ReportStatus, ReportTable, reportDate, statusLabel } from './report-ui';
import { Panel, selectClass } from './workspace-controls';

const metrics: Metric[] = [
  { id: 'open_commitment', label: 'Outstanding PO Value', format: 'money', description: 'Unreceived quantities × cost on approved, sent, and partial POs.' },
  { id: 'open_units', label: 'Open Units', description: 'Ordered units still due, excluding drafts and approvals.' },
  { id: 'approvals', label: 'Awaiting Approval', description: 'Purchase orders submitted for approval.', issue: true },
  { id: 'late', label: 'Overdue Receipts', description: 'Orders past due with units still outstanding.', issue: true },
  { id: 'partial', label: 'Partially Received', description: 'Purchase orders with partial receipts.' },
  { id: 'due_week', label: 'Due This Week', description: 'Open POs due today or in the next six days.' },
  { id: 'usable_fill', label: 'Usable Fill Rate', format: 'percent', description: 'Usable units received ÷ ordered units on POs due during the period.' },
  { id: 'on_time', label: 'On-Time Completion', format: 'percent', description: 'Fully received POs completed by due date, among those with a recorded completion.' },
  { id: 'exceptions', label: 'Receiving Issues', description: 'Receipt lines with damage, a recorded shortage, or a balance remaining.' },
];

const priority: Record<string, string> = { approval: 'Approve', overdue: 'Past due', partial: 'Partial', due: 'Due soon', open: 'Open' };
function purchaseHref(id: string) { return `/purchase-orders?po=${id}`; }
function rate(part: number, whole: number) {
  return whole ? `${(100 * part / whole).toFixed(1)}%` : '—';
}

export function PurchasingPerformance({ report, currency, view }: { report: PurchasingReport; currency: string; view: string }) {
  const [filter, setFilter] = useState('all');
  if (view === 'suppliers') return <div className="space-y-4">
    <ReportKpis definitions={metrics.filter(item => ['usable_fill','on_time','late'].includes(item.id))} metrics={report.metrics} currency={currency} />
    <Panel title="Supplier Performance by Due Date" description="Use fill, receiving damage, and on-time completions to compare suppliers. Orders without a recorded full receipt date are excluded from on-time rates.">
      <ReportTable rows={report.suppliers.map(row => ({ ...row, id: row.supplier_id, fill: row.ordered_units ? 100 * row.usable_units / row.ordered_units : null,
        on_time: row.timed_completions ? 100 * row.on_time_completions / row.timed_completions : null }))}
        name="supplier_performance" searchKeys={['supplier_name']} searchPlaceholder="Find a supplier" emptyMessage="No supplier purchase orders fell due during this period."
        actions={<ReportLink href="/supplier-scorecards">Full Scorecards</ReportLink>} columns={[
          { key: 'supplier_name', label: 'Supplier', className: 'min-w-36', sortable: true },
          { key: 'po_count', label: 'POs', sortable: true },
          { key: 'fill', label: 'Usable Fill', sortable: true, render: row => rate(row.usable_units, row.ordered_units) },
          { key: 'on_time', label: 'On Time', sortable: true, render: row => rate(row.on_time_completions, row.timed_completions) },
          { key: 'damaged_units', label: 'Damaged Units', sortable: true },
          { key: 'overdue_units', label: 'Overdue Units', sortable: true },
          { key: 'unknown_completions', label: 'Untimed Receipts', sortable: true },
          { key: 'actions', label: 'Late POs', render: row => row.late_orders.length ? <ul className="min-w-32 space-y-1">
            {row.late_orders.map(po => <li key={po.id}><ReportLink href={purchaseHref(po.id)}>{po.number}</ReportLink></li>)}
          </ul> : '—' },
        ]} />
    </Panel>
  </div>;
  if (view === 'receiving') return <div className="space-y-4">
    <ReportKpis definitions={metrics.filter(item => ['exceptions','partial','open_units'].includes(item.id))} metrics={report.metrics} currency={currency} />
    <Panel title="Receipt Discrepancies" description="Review the latest 100 receiving records with damage, a recorded shortage, or an outstanding balance. Open the PO to continue receiving or inspect its receipt history.">
      <ReportTable rows={report.receiving.map(row => ({ ...row, id: `${row.request_id}:${row.po_line_id}` }))}
        name="receipt_discrepancies" searchKeys={['po_number', 'sku', 'lot']} searchPlaceholder="Search PO, SKU, or lot" emptyMessage="No receipt discrepancies in this period." columns={[
          { key: 'po_number', label: 'PO', render: row => <ReportLink href={purchaseHref(row.po_id)}>{row.po_number}</ReportLink> },
          { key: 'sku', label: 'SKU', sortable: true },
          { key: 'lot', label: 'Lot' },
          { key: 'usable_quantity', label: 'Accepted', sortable: true },
          { key: 'damaged_quantity', label: 'Damaged', sortable: true, render: row => <ReportStatus issue={row.damaged_quantity > 0}>{row.damaged_quantity}</ReportStatus> },
          { key: 'remaining_quantity', label: 'Still Due', sortable: true },
          { key: 'confirmed_shortage', label: 'Shortage Confirmed', render: row => row.confirmed_shortage ? 'Yes' : '—' },
          { key: 'created_at', label: 'Receipt Date', sortable: true, render: row => new Date(row.created_at).toLocaleDateString() },
        ]} />
    </Panel>
  </div>;

  const queue = report.queue.filter(row => filter === 'all' || (filter === 'partial' ? row.status === 'partial' : row.priority === filter));
  return <div className="space-y-4">
    <ReportKpis definitions={metrics.slice(0, 6)} metrics={report.metrics} currency={currency} />
    <Panel title="Purchase Order Work Queue" description={report.queue_total > report.queue.length ?
      `Showing ${report.queue.length} of ${report.queue_total} open POs, with approvals and past-due receipts first.` :
      'Review approvals and past-due receipts first. Open an order to approve it, record a delivery, or review its vendor confirmation.'}>
      <label className="grid max-w-xs gap-1.5 text-sm font-medium">Queue
        <select className={selectClass} value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">All Open Purchase Orders</option>
          {Object.entries(priority).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
      </label>
      <ReportTable rows={queue} name="purchase_order_queue" searchKeys={['po_number','supplier','warehouse']}
        searchPlaceholder="Search PO, supplier, or warehouse" emptyMessage="No purchase orders in this queue."
        actions={<><ReportLink href="/purchase-orders">Manage Purchase Orders</ReportLink><ReportLink href="/reorder">Open Reorder</ReportLink></>}
        columns={[
          { key: 'po_number', label: 'Purchase Order', render: row => <ReportLink href={purchaseHref(row.id)}>{row.po_number}</ReportLink> },
          { key: 'supplier', label: 'Supplier', sortable: true, className: 'min-w-36' },
          { key: 'priority', label: 'Work Queue', render: row => <ReportStatus issue={row.priority === 'overdue'}>{priority[row.priority]}</ReportStatus> },
          { key: 'status', label: 'PO Status', render: row => <span className="capitalize">{statusLabel(row.status)}</span> },
          { key: 'warehouse', label: 'Warehouse', sortable: true },
          { key: 'expected_date', label: 'Due Date', sortable: true, render: row => reportDate(row.expected_date) },
          { key: 'received', label: 'Received', sortable: true },
          { key: 'remaining', label: 'Units Due', sortable: true },
          { key: 'commitment', label: 'Unreceived Value', sortable: true, render: row => formatCurrency(row.commitment, currency) },
        ]} />
    </Panel>
  </div>;
}
