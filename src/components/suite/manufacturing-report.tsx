'use client';

import { useState } from 'react';
import { formatCurrency, formatNumber } from '@/lib/format';
import { suiteReportHref, type ManufacturingReport, type Metric, type ReportPeriod } from '@/lib/suite-reports';
import { reportDate, ReportKpis, ReportLink, ReportStatus, ReportTable, statusLabel } from './report-ui';
import { Panel, selectClass } from './workspace-controls';

const metrics: Metric[] = [
  { id: 'planned_jobs', label: 'Planned Work Orders', description: 'Work orders that have not started.' },
  { id: 'active_jobs', label: 'Jobs in Progress', description: 'Work orders that have started and have not posted output.' },
  { id: 'late_jobs', label: 'Past-Due Jobs', description: 'Open jobs with a due date before today.', issue: true },
  { id: 'blocked_jobs', label: 'Jobs at Material Risk', description: 'Jobs with a projected shortage after earlier jobs draw from the same stock.', issue: true },
  { id: 'units_planned', label: 'Units Still to Build', description: 'Finished units planned on open work orders.' },
  { id: 'units_completed', label: 'Units Completed', description: 'Good units on work orders completed in the reporting period.' },
  { id: 'rework_units', label: 'Units Awaiting Rework', description: 'Units held for repair or review on active production jobs.', issue: true },
  { id: 'runs_posted', label: 'Production Runs Posted', description: 'Individual runs posted on versioned work orders during the period.' },
  { id: 'cost_posted', label: 'Posted Production Cost', format: 'money', description: 'Recorded material, labor, and overhead on completed work orders.' },
  { id: 'on_time', label: 'Work Orders Finished On Time', format: 'percent', description: 'Share of completed jobs posted on or before their due date.' },
];

export function ManufacturingPerformance({ report, view, currency, days }: { report: ManufacturingReport; view: string; currency: string; days: ReportPeriod }) {
  const [filter, setFilter] = useState('');
  const [shortages, setShortages] = useState(false);
  const money = (amount: number) => formatCurrency(amount, currency);
  if (view === 'materials') return <div className="space-y-4">
    <ReportKpis definitions={metrics.filter(item => ['blocked_jobs','late_jobs','units_planned'].includes(item.id))} metrics={report.metrics} currency={currency} />
    <Panel title="Component Demand" description="Compare component requirements from every open work order against eligible stock after sales-order reservations. Up to 200 components appear, starting with the largest shortages.">
      <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={shortages}
        onChange={event => setShortages(event.target.checked)} /> Show shortages only</label>
      <ReportTable rows={report.materials.filter(row => !shortages || row.shortage > 0).map(row => ({ ...row, id: row.product_id }))}
        name="production_material_requirements" searchKeys={['sku','name']} searchPlaceholder="Find a component"
        emptyMessage="No component demand matches this filter."
        actions={<><ReportLink href="/reorder">Open Reorder</ReportLink><ReportLink href="/purchase-orders">Open Purchase Orders</ReportLink></>}
        columns={[
          { key: 'sku', label: 'SKU', sortable: true },
          { key: 'name', label: 'Component', className: 'min-w-40', sortable: true },
          { key: 'required', label: 'Required', sortable: true },
          { key: 'available', label: 'Available', sortable: true },
          { key: 'shortage', label: 'Shortage', sortable: true, render: row => <ReportStatus issue={row.shortage > 0}>{formatNumber(row.shortage)}</ReportStatus> },
          { key: 'first_due', label: 'First Due', sortable: true, render: row => reportDate(row.first_due) },
        ]} />
    </Panel>
  </div>;
  if (view === 'costs') return <div className="space-y-4">
    <ReportKpis definitions={metrics.slice(5)} metrics={report.metrics} currency={currency} />
    <Panel title="Actual Cost by Finished Product" description="Costs include posted material, labor, and overhead. Unit cost is weighted by finished output.">
      <ReportTable rows={report.completed.map(row => ({ ...row, id: row.kit_id }))} name="production_costs" emptyMessage="No completed work orders in this period."
        searchKeys={['kit']} searchPlaceholder="Search finished products" columns={[
          { key: 'kit', label: 'Finished Product', className: 'min-w-40', sortable: true },
          { key: 'jobs', label: 'Completed Jobs', sortable: true },
          { key: 'units', label: 'Units', sortable: true },
          { key: 'material', label: 'Material', sortable: true, render: row => money(row.material) },
          { key: 'labor', label: 'Labor', sortable: true, render: row => money(row.labor) },
          { key: 'overhead', label: 'Overhead', sortable: true, render: row => money(row.overhead) },
          { key: 'total_cost', label: 'Total Cost', sortable: true, render: row => money(row.total_cost) },
          { key: 'unit_cost', label: 'Cost per Unit', sortable: true, render: row => row.unit_cost == null ? '—' : money(row.unit_cost) },
        ]} />
    </Panel>
  </div>;
  return <div className="space-y-4">
    <ReportKpis definitions={metrics.slice(0,8)} metrics={report.metrics} currency={currency} />
    <Panel title="Open Production Schedule" description="Review up to 200 open jobs in due-date order. The component check accounts for earlier jobs and stock at each scheduled work center.">
      <label className="grid max-w-xs gap-1.5 text-sm font-medium">Job Readiness
        <select className={selectClass} value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="">All Open Work Orders</option><option value="shortage">Material Shortage</option><option value="ready">Materials Available</option>
        </select>
      </label>
      <ReportTable rows={report.schedule.filter(row => !filter || (filter === 'shortage' ? row.problems > 0 : !row.problems))}
        name="production_schedule" searchKeys={['job_number','kit']} searchPlaceholder="Search work orders or kits" emptyMessage="No work orders match this filter." columns={[
          { key: 'job_number', label: 'Work Order', sortable: true, render: row => <ReportLink href={`${suiteReportHref('manufacturing',row.bom_revision_id ? 'production' : 'jobs',days)}&job=${row.id}#job-${row.id}`}>WO-{row.job_number}</ReportLink> },
          { key: 'kit', label: 'Finished Product', className: 'min-w-40', sortable: true },
          { key: 'work_center', label: 'Work Center', sortable: true },
          { key: 'status', label: 'Status', render: row => <ReportStatus>{statusLabel(row.status)}</ReportStatus> },
          { key: 'due_date', label: 'Due Date', sortable: true, render: row => reportDate(row.due_date) },
          { key: 'remaining', label: 'Units to Build', sortable: true },
          { key: 'problems', label: 'Short Components', sortable: true, render: row => <ReportStatus issue={row.problems > 0}>{row.problems}</ReportStatus> },
          { key: 'actions', label: 'Component Check', className: 'min-w-40', render: row => <details>
            <summary className="cursor-pointer font-medium text-primary">See {row.components.length} components</summary>
            <ul className="mt-1 space-y-1">{row.components.map(item => <li key={item.sku}>{item.sku} · {formatNumber(item.needed)} needed
              {item.projected_short > 0 && <span className="block font-medium text-destructive">{formatNumber(item.projected_short)} short</span>}</li>)}</ul>
          </details> },
        ]} />
    </Panel>
  </div>;
}
