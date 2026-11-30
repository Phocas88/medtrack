'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Download, ChartNoAxesCombined } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { AnalyticsScope, DrillSelection } from '@/lib/analytics-explorer';
import { exportToCSV } from '@/lib/csv';
import { formatCurrency, formatNumber } from '@/lib/format';
import {
  allAnalyticsMetrics, analyticsMetrics, suiteReportHref, type AnalyticsReport, type ReportPeriod,
} from '@/lib/suite-reports';
import { AnalyticsDrill, useAnalyticsDrill } from './analytics-drill';
import { AnalyticsBars, AnalyticsDistribution, AnalyticsKpis, AnalyticsTrend, reportSeries } from './analytics-charts';
import { orderHref, reportDate, ReportLink, ReportStatus, ReportTable, statusLabel } from './report-ui';
import { Panel, selectClass } from './workspace-controls';

type Section = keyof typeof analyticsMetrics;
const labels: Record<Section, string> = { inventory: 'Inventory', fulfillment: 'Fulfillment', inbound: 'Inbound', floor: 'Counts & Labor' };
const summaryMetrics = ['inventory_value','stockout_skus','open_orders','orders_shipped','shipment_hours','late_purchase_orders','count_accuracy','tasks_completed'];

export function AnalyticsPerformance({ report, view, days, warehouse }: {
  report: AnalyticsReport; view: string; days: ReportPeriod; warehouse?: string;
}) {
  const router = useRouter();
  const drill = useAnalyticsDrill();
  const [stockFilter, setStockFilter] = useState('all');
  const link = (tab: string, site = warehouse) => suiteReportHref('analytics', tab, days, site);
  const section = view === 'overview' ? null : view as Section;
  const definitions = section ? analyticsMetrics[section] :
    allAnalyticsMetrics.filter(metric => summaryMetrics.includes(metric.id));
  const scope: AnalyticsScope = {
    start: report.start, end: report.end, previous_start: report.previous_start, previous_end: report.previous_end,
    currency: report.currency, previous: report.previous, days, warehouseId: warehouse,
    warehouseName: report.warehouses.find(row => row.warehouse_id === warehouse)?.warehouse_name,
  };
  const metricLookup = new Map(allAnalyticsMetrics.map(metric => [metric.id,metric]));
  function inspect(metricId: string, segment: DrillSelection['segment']) {
    const metric = metricLookup.get(metricId);
    if (metric) drill.open({ metric, segment });
  }
  const relatedInventory = report.inventory.filter(row =>
    stockFilter === 'all' || row.state === stockFilter ||
    (stockFilter === 'expiring' && row.expiring > 0) || (stockFilter === 'restricted' && row.restricted > 0));

  return <div className="min-w-0 space-y-5">
    <section className="flex min-w-0 flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-[#2e1944] p-4 text-white sm:p-5">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <ChartNoAxesCombined aria-hidden className="size-5 text-[#dcc3f5]" />{section ? labels[section] : 'Operations Overview'}
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-[#efddfa]">
          {reportDate(report.start)} – {reportDate(report.end)} · {scope.warehouseName ?? 'All warehouses'} · {report.time_zone}
        </p>
        <p className="mt-1 text-xs text-[#efddfa]">Select a KPI or chart value to inspect its source records.</p>
      </div>
      <Button size="sm" variant="outline" className="border-white/30 bg-white/10 text-white hover:bg-white/20 hover:text-white"
        type="button" onClick={() => exportToCSV(definitions.map(metric => ({
          Metric: metric.label, Value: report.metrics[metric.id], 'Previous period': report.previous[metric.id] ?? null,
          'Period start': report.start, 'Period end': report.end, 'Warehouse scope': metricScope(metric.id, report, warehouse),
          Currency: metric.format === 'money' ? report.currency : '',
        })), 'invexiqs_analytics_kpis')}><Download aria-hidden className="mr-1.5 size-4" />KPI CSV</Button>
    </section>
    <AnalyticsKpis values={report.metrics} definitions={definitions} scope={scope} onDrill={drill.open} />
    {section === null && <>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.62fr)_minmax(0,1fr)]">
        <AnalyticsTrend title="Order & Shipment Activity" days={report.trend} prior={report.prior_trend} series={reportSeries.orders} onDrill={drill.open} />
        <AnalyticsBars title="Inventory Value by Warehouse" description="Select a site to filter the dashboard’s warehouse metrics."
          format={value => formatCurrency(value,report.currency)}
          items={report.warehouses.filter(row => row.warehouse_id).sort((a,b) => b.stock_value-a.stock_value).slice(0,8).map(row => ({
            key: row.warehouse_id!, label: row.warehouse_name, value: row.stock_value, active: row.warehouse_id===warehouse,
            onSelect: () => router.push(suiteReportHref('analytics','overview',days,row.warehouse_id===warehouse ? undefined : row.warehouse_id!)),
          }))} />
      </div>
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
    {section === 'inventory' && <>
      <AnalyticsBars title="SKU Stock Condition" description="Select a condition to inspect the SKUs in that group."
        items={report.stock_mix.map(slice => ({
          ...slice, label: stockLabels[slice.key] ?? slice.key,
          onSelect: () => inspect('active_products',{key:slice.key,label:stockLabels[slice.key] ?? slice.key}),
        }))} />
      <div id="report-details" className="scroll-mt-24">
      <Panel title="Inventory by SKU" description="Use the stock filters to see reorder risks, expiring inventory, or restricted lots. Usable units are shown before sales-order reservations. Up to 150 SKUs are listed, with exceptions first.">
        <label className="grid max-w-xs gap-1.5 text-sm font-medium">Stock Condition
          <select className={selectClass} value={stockFilter} onChange={event => setStockFilter(event.target.value)}>
            <option value="all">All conditions</option><option value="out">Out of stock</option><option value="low">Low stock</option>
            <option value="restricted">Restricted units</option><option value="expiring">Expiring within 30 days</option>
          </select>
        </label>
        <ReportTable rows={relatedInventory} columns={[
          { key: 'sku', label: 'SKU', sortable: true,
            render: row => <ReportLink href={`/products?record=${row.id}`}>{row.sku}</ReportLink> },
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
    </div></>}
    {section === 'fulfillment' && <>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.62fr)_minmax(0,1fr)]">
        <AnalyticsTrend title="Order & Shipment Activity" days={report.trend} prior={report.prior_trend} series={reportSeries.orders} onDrill={drill.open} />
        <AnalyticsDistribution title="Open Order Aging"
          items={Object.entries(ageBands).map(([key,label]) => ({
            key,label,value:report.order_aging.find(slice => slice.key===key)?.value ?? 0,
            onSelect: () => inspect('open_orders',{key,label}),
          }))} />
      </div>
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
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.62fr)_minmax(0,1fr)]">
        <AnalyticsTrend title="Inbound & Outbound Units" days={report.trend} prior={report.prior_trend} series={reportSeries.units} onDrill={drill.open} />
        <AnalyticsBars title="Units Due by Supplier" description="Select a supplier to inspect its outstanding purchase orders."
          items={report.inbound_by_supplier.map(slice => ({
            ...slice, label: slice.label ?? 'Supplier', onSelect: () => inspect('units_on_order',{ key:slice.key,label:slice.label ?? 'Supplier' }),
          }))} />
      </div>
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
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.62fr)_minmax(0,1fr)]">
        <AnalyticsTrend title="Floor Activity" days={report.trend} prior={report.prior_trend} series={reportSeries.floor} onDrill={drill.open} />
        <AnalyticsBars title="Open Tasks by Type" description="Select a process to inspect the work waiting on the floor."
          items={report.task_mix.map(slice => {
            const label = statusLabel(slice.key);
            return {...slice,label,onSelect:() => inspect('open_tasks',{key:slice.key,label})};
          })} />
      </div>
      <div id="report-details" className="scroll-mt-24 space-y-4">
        <Panel title="Open Count Documents" description="Up to 150 counts by due date.">
          <ReportTable rows={report.counts} columns={[
            { key: 'count_number', label: 'Document', render: row => <ReportLink href={`/cycle-counts?record=${row.id}`}>{row.count_number}</ReportLink> },
            { key: 'status', label: 'Status', render: row => <ReportStatus issue={row.status === 'pending_review'}>{statusLabel(row.status)}</ReportStatus> },
            { key: 'planned_date', label: 'Planned', sortable: true, render: row => reportDate(row.planned_date) },
            { key: 'checked', label: 'Counted Lines', sortable: true },
            { key: 'variance', label: 'Absolute Unit Variance', sortable: true },
          ]} searchKeys={['count_number']} searchPlaceholder="Search count documents" name="open_count_documents" emptyMessage="No open count documents." />
        </Panel>
        <Panel title="Open Floor Tasks" description="Up to 150 tasks ordered by priority and age.">
          <ReportTable rows={report.tasks} columns={[
            { key: 'title', label: 'Task', className: 'min-w-44', render: row => <ReportLink href={`/task-board?record=${row.id}`}>{row.title}</ReportLink> },
            { key: 'task_type', label: 'Type', render: row => <span className="capitalize">{statusLabel(row.task_type)}</span> },
            { key: 'status', label: 'Status', render: row => <ReportStatus>{statusLabel(row.status)}</ReportStatus> },
            { key: 'priority', label: 'Priority', sortable: true },
            { key: 'hours', label: 'Age (Hours)', sortable: true },
          ]} searchKeys={['title', 'task_type']} searchPlaceholder="Search task or task type" name="floor_task_backlog" emptyMessage="No open floor tasks." />
        </Panel>
      </div>
    </>}
    <AnalyticsDrill scope={scope} {...drill.panel} />
  </div>;
}

const ageBands = { under_24: 'Under 24 hours', '24_to_48': '24–48 hours', over_48: 'Over 48 hours' };

const stockLabels: Record<string, string> = { healthy: 'In stock', out: 'Out of stock', low: 'Low stock', expiring: 'Expiring', restricted: 'Restricted' };

function metricScope(id: string, report: AnalyticsReport, warehouse?: string) {
  if (!warehouse || id === 'committed_units' || analyticsMetrics.fulfillment.some(metric => metric.id === id)) return 'All warehouses';
  return report.warehouses.find(row => row.warehouse_id === warehouse)?.warehouse_name ?? 'Selected warehouse';
}
