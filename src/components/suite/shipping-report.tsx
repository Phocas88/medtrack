'use client';

import { useState } from 'react';
import { formatCurrency } from '@/lib/format';
import type { Metric, ShippingReport } from '@/lib/suite-reports';
import { orderHref, reportDate, ReportKpis, ReportLink, ReportStatus, ReportTable, statusLabel } from './report-ui';
import { Panel, selectClass } from './workspace-controls';

const metrics: Metric[] = [
  { id: 'shipped_orders', label: 'Orders Shipped', description: 'Orders fully shipped in the period, excluding POS pickups.' },
  { id: 'delivered_orders', label: 'Confirmed Delivered', description: 'Shipped orders with a delivered status from carrier tracking.' },
  { id: 'missing_tracking', label: 'Without Tracking', description: 'Shipped orders without tracking on the order, a shipment, or a carton.', issue: true },
  { id: 'carrier_exceptions', label: 'Carrier Exceptions', description: 'Current tracking issues reported on orders and cartons.', issue: true },
  { id: 'planned_loads', label: 'Planned Freight Loads', description: 'Scheduled loads awaiting dispatch.' },
  { id: 'late_pickups', label: 'Past Planned Pickup', description: 'Loads that have passed their pickup time and remain planned.', issue: true },
  { id: 'in_transit', label: 'Dispatched Loads', description: 'Loads marked dispatched that have not been marked delivered.' },
  { id: 'planned_cost', label: 'Planned Freight Cost', format: 'money', description: 'Current estimated cost on planned freight loads.' },
];
const issues: Record<string, string> = {
  return_to_sender: 'Return to Sender', failure: 'Delivery Failed', cancelled: 'Tracking Cancelled', error: 'Tracking Error', available_for_pickup: 'Available for Pickup',
};

export function ShippingPerformance({ report, view, currency }: { report: ShippingReport; view: string; currency: string }) {
  const [filter, setFilter] = useState('');
  if (view === 'exceptions') return <div className="space-y-4">
    <ReportKpis definitions={metrics.slice(2,4)} metrics={report.metrics} currency={currency} />
    <Panel title="Carrier Issues" description="Filter the latest 250 order and carton notices by carrier status. Open the delivery queue to create or resolve a follow-up.">
      <label className="grid max-w-xs gap-1.5 text-sm font-medium">Carrier Status
        <select className={selectClass} value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="">All Carrier Issues</option>
          {Object.entries(issues).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <ReportTable rows={report.exceptions.filter(row => !filter || row.delivery_status === filter).map(row => ({ ...row, id: `${row.source_kind}:${row.source_id}` }))}
        name="carrier_issues" searchKeys={['order_number','tracking_number','carton_number']}
        searchPlaceholder="Search order, carton, or tracking" emptyMessage="No carrier issues match this status."
        actions={<ReportLink href="/delivery-exceptions">Manage Delivery Issues</ReportLink>} columns={[
          { key: 'order_number', label: 'Order', render: row => <ReportLink href={orderHref(row.order_number)}>{row.order_number}</ReportLink> },
          { key: 'carton_number', label: 'Carton' },
          { key: 'tracking_number', label: 'Tracking', className: 'min-w-32 break-words' },
          { key: 'delivery_status', label: 'Carrier Status', render: row => <ReportStatus issue>{issues[row.delivery_status] ?? statusLabel(row.delivery_status)}</ReportStatus> },
          { key: 'updated_at', label: 'Last Carrier Update', sortable: true, render: row => row.updated_at ? new Date(row.updated_at).toLocaleString() : '—' },
          { key: 'actions', label: 'Follow-up', render: row => row.followup_id ?
            <ReportLink href={`/warehouse-followups?order=${row.order_id}${row.followup_resolved_at ? '&filter=resolved' : ''}`}>
              {row.followup_resolved_at ? 'Resolved' : 'Open Follow-up'}
            </ReportLink> : <ReportLink href="/delivery-exceptions">Review</ReportLink> },
        ]} />
    </Panel>
    <Panel title="Orders Without Tracking" description="Review up to 100 recently shipped orders with no recorded order, shipment, or carton tracking number.">
      <ReportTable rows={report.untracked} name="shipments_without_tracking" searchKeys={['order_number','carrier']}
        searchPlaceholder="Search order or carrier" emptyMessage="No untracked orders in this period." columns={[
          { key: 'order_number', label: 'Order', render: row => <ReportLink href={orderHref(row.order_number)}>{row.order_number}</ReportLink> },
          { key: 'carrier', label: 'Carrier', sortable: true },
          { key: 'ship_date', label: 'Ship Date', sortable: true, render: row => reportDate(row.ship_date) },
        ]} />
    </Panel>
  </div>;
  return <div className="space-y-4">
    <ReportKpis definitions={metrics} metrics={report.metrics} currency={currency} />
    <Panel title="Carrier Scorecard" description="Compare shipments by carrier and tracking outcome. Label cost is shown where the order has a recorded rate.">
      <ReportTable rows={report.carriers.map(row => ({ ...row, id: row.carrier }))}
        name="carrier_performance" searchKeys={['carrier']} searchPlaceholder="Find a carrier" emptyMessage="No completed shipments in this period." columns={[
          { key: 'carrier', label: 'Carrier', className: 'min-w-36', sortable: true },
          { key: 'orders', label: 'Shipped Orders', sortable: true },
          { key: 'delivered', label: 'Delivered', sortable: true },
          { key: 'in_transit', label: 'In Transit', sortable: true },
          { key: 'exceptions', label: 'Carrier Issues', sortable: true },
          { key: 'missing_tracking', label: 'Without Tracking', sortable: true },
          { key: 'recorded_cost', label: 'Recorded Label Cost', sortable: true, render: row => row.recorded_cost == null ? '—' : formatCurrency(row.recorded_cost,currency) },
        ]} />
    </Panel>
  </div>;
}
