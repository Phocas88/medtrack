'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { exportToCSV } from '@/lib/csv';
import { formatCurrency, formatNumber } from '@/lib/format';
import {
  allAnalyticsMetrics, analyticsMetrics, suiteReportHref, type AnalyticsReport, type Metric, type ReportPeriod, type TrendDay,
} from '@/lib/suite-reports';
import { cn } from '@/lib/utils';
import { orderHref, reportDate, ReportKpis, ReportLink, ReportStatus, ReportTable, statusLabel } from './report-ui';
import { Panel, selectClass } from './workspace-controls';

const shortDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

type SeriesKey = Exclude<keyof TrendDay, 'day'>;
type Series = { key: SeriesKey; name: string };
const trendGroups = {
  fulfillment: [{ key: 'orders', name: 'Orders Received' }, { key: 'shipments', name: 'Shipments Posted' }],
  stock: [{ key: 'received_units', name: 'Units Received' }, { key: 'shipped_units', name: 'Units Shipped' }],
  floor: [{ key: 'tasks', name: 'Tasks Completed' }, { key: 'counts', name: 'Counts Approved' }],
} satisfies Record<string, Series[]>;

function ActivityTrend({ title, days, series, name }: { title: string; days: TrendDay[]; series: Series[]; name: string }) {
  const [showData, setShowData] = useState(false);
  const [selected, setSelected] = useState<number>();
  const interval = days.length > 32 ? 7 : days.length > 14 ? 2 : 1;
  const points = Array.from({ length: Math.ceil(days.length / interval) }, (_, index) => {
    const range = days.slice(index * interval, (index + 1) * interval);
    return {
      id: range[0].day,
      label: interval === 1 ? shortDate.format(new Date(range[0].day)) :
        `${shortDate.format(new Date(range[0].day))}–${shortDate.format(new Date(range.at(-1)!.day))}`,
      values: series.map(item => range.reduce((sum, row) => sum + row[item.key], 0)),
    };
  });
  const maximum = Math.max(1, ...points.flatMap(point => point.values));
  const point = points[selected ?? points.length - 1];
  return <Panel title={title} description={interval === 1 ? 'Daily activity in the selected period.' : `Activity grouped into ${interval}-day intervals.`}>
    {point && <figure className="min-w-0 space-y-3">
      <figcaption className="flex flex-wrap justify-between gap-2 text-sm">
        <span className="font-semibold">{point.label}</span>
        <span className="flex flex-wrap gap-x-4 gap-y-1">
          {series.map((item, index) => <span key={item.key} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn('size-2.5 rounded-sm', index === 0 ? 'bg-primary' : 'bg-[hsl(18_78%_51%)]')} />
            {item.name} <strong className="tabular-nums">{formatNumber(point.values[index])}</strong>
          </span>)}
        </span>
      </figcaption>
      <div className="grid h-32 min-w-0 gap-0.5 border-b sm:h-44 sm:gap-1" style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}>
        {points.map((bucket, index) => <button type="button" key={bucket.id}
          onClick={() => setSelected(index)} onFocus={() => setSelected(index)}
          aria-label={`${bucket.label}, ${series.map((item, i) => `${item.name} ${bucket.values[i]}`).join(', ')}`}
          aria-pressed={point.id === bucket.id}
          className={cn('flex h-full min-w-0 items-end justify-center gap-px rounded-t-sm px-px hover:bg-muted', point.id === bucket.id && 'bg-muted')}>
          {bucket.values.map((value, seriesIndex) => <span key={series[seriesIndex].key} aria-hidden="true"
            className={cn('w-1/2 max-w-7 rounded-t-sm', seriesIndex === 0 ? 'bg-primary' : 'bg-[hsl(18_78%_51%)]')}
            style={{ height: value ? `max(3px, ${value * 100 / maximum}%)` : 0 }} />)}
        </button>)}
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{points[0].label}</span><span>{points.at(-1)?.label}</span>
      </div>
    </figure>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="sm" aria-expanded={showData} onClick={() => setShowData(value => !value)}>
        {showData ? 'Hide Daily Totals' : 'View Daily Totals'}
      </Button>
      <Button type="button" variant="outline" size="sm" onClick={() => exportToCSV(days, name, [
        { key: 'day', label: 'Date' }, ...series.map(item => ({ key: item.key, label: item.name })),
      ])}><Download aria-hidden="true" className="mr-1.5 size-4" />Trend CSV</Button>
    </div>
    {showData && <ReportTable rows={days} name={name} emptyMessage="No activity in this period." columns={[
      { key: 'day', label: 'Date', sortable: true, render: row => reportDate(row.day) },
      ...series.map(item => ({ key: item.key, label: item.name, sortable: true })),
    ]} />}
  </Panel>;
}

function withLinks(metrics: Metric[], href: string) {
  return metrics.map(metric => ({ ...metric, href: metric.href ?? href }));
}

type Section = keyof typeof analyticsMetrics;
const labels: Record<Section, string> = { inventory: 'Inventory', fulfillment: 'Fulfillment', inbound: 'Inbound', floor: 'Counts & Labor' };
const summaryMetrics = ['inventory_value','stockout_skus','open_orders','orders_shipped','shipment_hours','late_purchase_orders','count_accuracy','tasks_completed'];

export function AnalyticsPerformance({ report, view, days, warehouse }: {
  report: AnalyticsReport; view: string; days: ReportPeriod; warehouse?: string;
}) {
  const [stockFilter, setStockFilter] = useState('all');
  const link = (tab: string, site = warehouse) => suiteReportHref('analytics', tab, days, site);
  const section = view === 'overview' ? null : view as Section;
  const definitions = section ? withLinks(analyticsMetrics[section], '#report-details') :
    allAnalyticsMetrics.filter(metric => summaryMetrics.includes(metric.id)).map(metric => ({
      ...metric,
      href: link(Object.keys(analyticsMetrics).find(key => analyticsMetrics[key as Section].some(item => item.id === metric.id)) ?? 'inventory'),
    }));
  const relatedInventory = report.inventory.filter(row =>
    stockFilter === 'all' || row.state === stockFilter ||
    (stockFilter === 'expiring' && row.expiring > 0) || (stockFilter === 'restricted' && row.restricted > 0));

  return <div className="min-w-0 space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold">{section ? labels[section] : 'Operations Overview'}</h2>
        <p className="text-xs text-muted-foreground">
          {reportDate(report.start)} – {reportDate(report.end)} · Compared with {reportDate(report.previous_start)} – {reportDate(report.previous_end)}
        </p>
      </div>
      <Button size="sm" variant="outline" type="button" onClick={() => exportToCSV(definitions.map(metric => ({
        Metric: metric.label, Value: report.metrics[metric.id], 'Previous period': report.previous[metric.id] ?? null,
        'Period start': report.start, 'Period end': report.end, 'Warehouse scope': metricScope(metric.id, report, warehouse),
        Currency: metric.format === 'money' ? report.currency : '',
      })), 'invexiqs_analytics_kpis')}><Download aria-hidden="true" className="mr-1.5 size-4" />KPI CSV</Button>
    </div>
    <ReportKpis metrics={report.metrics} previous={report.previous} definitions={definitions} currency={report.currency} />
    {section === null && <>
      <ActivityTrend key={report.start} title="Order & Shipment Activity" days={report.trend} series={trendGroups.fulfillment} name="order_shipment_activity" />
      <Panel title="Warehouse Comparison">
        <ReportTable rows={report.warehouses.map(row => ({ ...row, id: row.warehouse_id ?? 'unassigned' }))}
          name="warehouse_comparison" emptyMessage="Add a warehouse to compare locations." columns={[
            { key: 'warehouse_name', label: 'Warehouse', render: row => row.warehouse_id ?
              <ReportLink href={link('inventory', row.warehouse_id)}>{row.warehouse_name}</ReportLink> : row.warehouse_name },
            { key: 'stock_units', label: 'On Hand', sortable: true },
            { key: 'stock_value', label: 'Stock Value', sortable: true, render: row => formatCurrency(row.stock_value, report.currency) },
            { key: 'unavailable_units', label: 'Restricted', sortable: true },
            { key: 'stocked_skus', label: 'Stocked SKUs', sortable: true },
            { key: 'open_picks', label: 'Open Picks', sortable: true },
            { key: 'overdue_counts', label: 'Overdue Counts', sortable: true },
          ]} />
      </Panel>
    </>}
    {section === 'inventory' && <div id="report-details" className="scroll-mt-24">
      <Panel title="Inventory by SKU" description="Use the stock filters to see reorder risks, expiring inventory, or restricted lots. Usable units are shown before sales-order reservations. Up to 150 SKUs are listed, with exceptions first.">
        <label className="grid max-w-xs gap-1.5 text-sm font-medium">Stock Condition
          <select className={selectClass} value={stockFilter} onChange={event => setStockFilter(event.target.value)}>
            <option value="all">All conditions</option><option value="out">Out of stock</option><option value="low">Low stock</option>
            <option value="restricted">Restricted units</option><option value="expiring">Expiring within 30 days</option>
          </select>
        </label>
        <ReportTable rows={relatedInventory} columns={[
          { key: 'sku', label: 'SKU', sortable: true },
          { key: 'name', label: 'Product', sortable: true, className: 'min-w-40' },
          { key: 'state', label: 'Condition', render: row => <ReportStatus issue={row.state !== 'healthy'}>{stockLabels[row.state] ?? row.state}</ReportStatus> },
          { key: 'on_hand', label: 'On Hand', sortable: true },
          { key: 'usable', label: 'Usable', sortable: true },
          { key: 'threshold', label: 'Reorder Point', sortable: true },
          { key: 'expiring', label: 'Expiring', sortable: true },
          { key: 'restricted', label: 'Restricted', sortable: true },
          { key: 'value', label: 'Receipt Cost Value', sortable: true, render: row => formatCurrency(row.value, report.currency) },
        ]} searchKeys={['sku', 'name']} searchPlaceholder="Search SKUs or products" name="inventory_by_sku" emptyMessage="No inventory matches this condition."
        actions={<ReportLink href="/reorder">Open Reorder</ReportLink>} />
      </Panel>
    </div>}
    {section === 'fulfillment' && <>
      <ActivityTrend key={report.start} title="Order & Shipment Activity" days={report.trend} series={trendGroups.fulfillment} name="order_shipment_activity" />
      <div id="report-details" className="scroll-mt-24">
        <Panel title="Open Sales Orders" description="The oldest 150 confirmed or picking orders across the workspace.">
          <ReportTable rows={report.backlog} columns={[
            { key: 'order_number', label: 'Order', render: row => <ReportLink href={orderHref(row.order_number)}>{row.order_number}</ReportLink> },
            { key: 'customer', label: 'Customer', className: 'min-w-40' },
            { key: 'status', label: 'Status', render: row => <ReportStatus>{statusLabel(row.status)}</ReportStatus> },
            { key: 'hours', label: 'Age (Hours)', sortable: true, render: row => <ReportStatus issue={row.hours > 48}>{formatNumber(row.hours)} h</ReportStatus> },
            { key: 'remaining', label: 'Units Due', sortable: true },
            { key: 'value', label: 'Merchandise Value', sortable: true, render: row => formatCurrency(row.value, report.currency) },
          ]} searchKeys={['order_number', 'customer']} searchPlaceholder="Search orders or customers" name="fulfillment_backlog" emptyMessage="No open orders." />
        </Panel>
      </div>
    </>}
    {section === 'inbound' && <>
      <ActivityTrend key={report.start} title="Inbound & Outbound Units" days={report.trend} series={trendGroups.stock} name="inventory_flow" />
      <div id="report-details" className="scroll-mt-24">
        <Panel title="Open Purchase Orders" description="Up to 150 orders, starting with the earliest due dates.">
          <ReportTable rows={report.inbound} columns={[
            { key: 'po_number', label: 'PO', render: row => <ReportLink href={`/purchase-orders?po=${row.id}`}>{row.po_number}</ReportLink> },
            { key: 'supplier', label: 'Supplier', className: 'min-w-40' },
            { key: 'status', label: 'Status', render: row => <ReportStatus>{statusLabel(row.status)}</ReportStatus> },
            { key: 'expected_date', label: 'Due', sortable: true, render: row => reportDate(row.expected_date) },
            { key: 'remaining', label: 'Units Due', sortable: true },
          ]} searchKeys={['po_number','supplier']} searchPlaceholder="Search purchase orders or suppliers" name="inbound_backlog" emptyMessage="No open purchase orders." />
        </Panel>
      </div>
    </>}
    {section === 'floor' && <>
      <ActivityTrend key={report.start} title="Floor Activity" days={report.trend} series={trendGroups.floor} name="floor_activity" />
      <div id="report-details" className="scroll-mt-24 space-y-4">
        <Panel title="Open Count Documents" description="Up to 150 counts by due date.">
          <ReportTable rows={report.counts} columns={[
            { key: 'count_number', label: 'Document', render: row => <ReportLink href="/cycle-counts">{row.count_number}</ReportLink> },
            { key: 'status', label: 'Status', render: row => <ReportStatus issue={row.status === 'pending_review'}>{statusLabel(row.status)}</ReportStatus> },
            { key: 'planned_date', label: 'Planned', sortable: true, render: row => reportDate(row.planned_date) },
            { key: 'checked', label: 'Counted Lines', sortable: true },
            { key: 'variance', label: 'Absolute Unit Variance', sortable: true },
          ]} searchKeys={['count_number']} searchPlaceholder="Search count documents" name="open_count_documents" emptyMessage="No open count documents." />
        </Panel>
        <Panel title="Open Floor Tasks" description="Up to 150 tasks ordered by priority and age.">
          <ReportTable rows={report.tasks} columns={[
            { key: 'title', label: 'Task', className: 'min-w-44', render: row => <ReportLink href="/task-board">{row.title}</ReportLink> },
            { key: 'task_type', label: 'Type', render: row => <span className="capitalize">{statusLabel(row.task_type)}</span> },
            { key: 'status', label: 'Status', render: row => <ReportStatus>{statusLabel(row.status)}</ReportStatus> },
            { key: 'priority', label: 'Priority', sortable: true },
            { key: 'hours', label: 'Age (Hours)', sortable: true },
          ]} searchKeys={['title', 'task_type']} searchPlaceholder="Search task or task type" name="floor_task_backlog" emptyMessage="No open floor tasks." />
        </Panel>
      </div>
    </>}
  </div>;
}

const stockLabels: Record<string, string> = { healthy: 'In stock', out: 'Out of stock', low: 'Low stock', expiring: 'Expiring', restricted: 'Restricted' };

function metricScope(id: string, report: AnalyticsReport, warehouse?: string) {
  if (!warehouse || (analyticsMetrics.fulfillment as Metric[]).some(metric => metric.id === id)) return 'All warehouses';
  return report.warehouses.find(row => row.warehouse_id === warehouse)?.warehouse_name ?? 'Selected warehouse';
}
