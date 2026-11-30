'use client';

import { useState } from 'react';
import { formatCurrency } from '@/lib/format';
import type { CommerceReport, Metric } from '@/lib/suite-reports';
import { orderHref, ReportKpis, ReportLink, ReportStatus, ReportTable, statusLabel } from './report-ui';
import { Panel, selectClass } from './workspace-controls';

const metrics: Metric[] = [
  { id: 'order_value', label: 'Channel Order Value', format: 'money', description: 'Merchandise value from Shopify, WooCommerce, and wholesale portal orders placed in the period.' },
  { id: 'orders', label: 'Orders Received', description: 'Channel orders created in the period, excluding drafts and cancellations.' },
  { id: 'buyers', label: 'Distinct Buyers', description: 'Unique customers who placed a channel order in the period.' },
  { id: 'open_orders', label: 'Open Channel Orders', description: 'Channel orders confirmed or currently being picked.' },
  { id: 'import_issues', label: 'Imports Needing Review', description: 'WooCommerce imports that have no linked warehouse order.', issue: true },
  { id: 'published', label: 'Catalog SKUs', description: 'Active SKUs visible to wholesale buyers.' },
  { id: 'stockouts', label: 'Catalog Stockouts', description: 'Published SKUs with no eligible stock after reservations.', issue: true },
  { id: 'price_tiers', label: 'Published Price Breaks', description: 'Customer quantity breaks on published products.' },
];

export function CommercePerformance({ report, view, currency }: { report: CommerceReport; view: string; currency: string }) {
  const [channel, setChannel] = useState('');
  if (view === 'catalog') return <div className="space-y-4">
    <ReportKpis definitions={metrics.slice(5)} metrics={report.metrics} currency={currency} />
    <Panel title="Catalog Availability" description="See up to 200 published SKUs, starting with the lowest stock. Availability is eligible on-hand stock less existing warehouse reservations.">
      <ReportTable rows={report.catalog} name="catalog_availability" searchKeys={['sku','name']} searchPlaceholder="Search catalog"
        emptyMessage="The wholesale catalog has no published products." columns={[
          { key: 'sku', label: 'SKU', sortable: true },
          { key: 'name', label: 'Product', sortable: true, className: 'min-w-36' },
          { key: 'price', label: 'Base Price', sortable: true, render: row => formatCurrency(row.price, currency) },
          { key: 'sellable', label: 'Available Units', sortable: true, render: row => <ReportStatus issue={!row.sellable}>{row.sellable}</ReportStatus> },
          { key: 'tiers', label: 'Customer Price Breaks', sortable: true },
        ]} />
    </Panel>
  </div>;
  return <div className="space-y-4">
    <ReportKpis definitions={metrics.slice(0,5)} metrics={report.metrics} currency={currency} />
    <Panel title="Sales Channels" description="Compare channel demand and fulfillment workload. Merchandise values exclude taxes and shipping fees.">
      <ReportTable rows={report.channels.map(item => ({ ...item, id: item.channel }))}
        name="commerce_channels" emptyMessage="Channel activity appears when a portal, Shopify, or WooCommerce order is recorded." columns={[
          { key: 'channel', label: 'Channel', className: 'min-w-36', render: row => <button
            className="text-left font-medium text-primary underline" type="button" aria-pressed={channel === row.channel} onClick={() => setChannel(channel === row.channel ? '' : row.channel)}>
            {row.channel}</button> },
          { key: 'orders', label: 'Period Orders', sortable: true },
          { key: 'buyers', label: 'Buyers', sortable: true },
          { key: 'open_orders', label: 'Open Orders', sortable: true },
          { key: 'value', label: 'Merchandise Value', sortable: true, render: row => formatCurrency(row.value, currency) },
        ]} />
    </Panel>
    <Panel title="Channel Order History" description={report.order_total > report.orders.length
      ? `Showing ${report.orders.length} of ${report.order_total} channel orders, with open orders first.`
      : 'Review recent orders and older orders awaiting shipment.'}>
      <label className="grid max-w-xs gap-1.5 text-sm font-medium">Sales Channel
        <select className={selectClass} value={channel} onChange={event => setChannel(event.target.value)}>
          <option value="">All Channels</option>
          {report.channels.map(row => <option key={row.channel} value={row.channel}>{row.channel}</option>)}
        </select>
      </label>
      <ReportTable rows={report.orders.filter(row => !channel || row.channel === channel)}
        name="channel_orders" searchKeys={['order_number','customer']} searchPlaceholder="Search order or customer"
        emptyMessage="No orders match this channel." columns={[
          { key: 'order_number', label: 'Order', className: 'min-w-36 break-all', render: row => <ReportLink href={orderHref(row.order_number)}>{row.order_number}</ReportLink> },
          { key: 'customer', label: 'Customer', className: 'min-w-36', sortable: true },
          { key: 'channel', label: 'Channel', sortable: true },
          { key: 'status', label: 'Status', render: row => <ReportStatus>{statusLabel(row.status)}</ReportStatus> },
          { key: 'created_at', label: 'Placed', sortable: true, render: row => new Date(row.created_at).toLocaleDateString() },
          { key: 'remaining', label: 'Units Due', sortable: true },
          { key: 'value', label: 'Merchandise Value', sortable: true, render: row => formatCurrency(row.value, currency) },
        ]} />
    </Panel>
  </div>;
}
