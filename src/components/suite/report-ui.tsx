'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTransition, type ReactNode } from 'react';
import { ArrowUpRight, Download } from 'lucide-react';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Button } from '@/components/ui/button';
import { exportToCSV } from '@/lib/csv';
import { formatCurrency } from '@/lib/format';
import type { SuiteProductId } from '@/lib/product-suite';
import { reportPeriods, suiteReportHref, type Metric, type ReportPeriod, type ReportValues } from '@/lib/suite-reports';
import { cn } from '@/lib/utils';
import { ActionForm, Field, selectClass, type Option } from './workspace-controls';

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const dayFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

export function reportDate(value: string | null) {
  return value ? dayFormat.format(new Date(`${value}T12:00:00Z`)) : '—';
}

export function reportMetric(value: number | null | undefined, metric: Metric, currency: string) {
  if (value == null) return '—';
  switch (metric.format) {
    case 'money': return formatCurrency(value, currency);
    case 'percent': return `${number.format(value)}%`;
    case 'hours': return `${number.format(value)} h`;
    case 'minutes': return `${number.format(value)} min`;
    default: return number.format(value);
  }
}

export function ReportKpis({ metrics, definitions, previous, currency }: {
  metrics: ReportValues; definitions: Metric[]; previous?: ReportValues; currency: string;
}) {
  return <dl className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,11.5rem),1fr))] gap-3">
    {definitions.map(metric => {
      const value = metrics[metric.id];
      const prior = previous?.[metric.id];
      const diff = value != null && prior != null ? value - prior : null;
      return <div key={metric.id} className="flex min-w-0 flex-col rounded-lg border bg-card p-3.5 sm:p-4">
        <dt className="text-sm font-medium leading-snug text-muted-foreground">
          {metric.href ? <Link href={metric.href} className="inline-flex items-center gap-1.5 text-primary hover:underline">
            {metric.label}<ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
          </Link> : metric.label}
        </dt>
        <dd className={cn('my-1.5 break-words text-2xl font-semibold tabular-nums', metric.issue && (value ?? 0) > 0 ? 'text-destructive' : 'text-heading')}>
          {reportMetric(value, metric, currency)}
        </dd>
        {diff != null && <dd className="mb-1 text-xs font-medium text-primary">
          {diff > 0 ? '+' : ''}{metric.format === 'percent' ? `${number.format(diff)} pp` : reportMetric(diff, metric, currency)} vs previous
        </dd>}
        <dd className="mt-auto text-xs leading-relaxed text-muted-foreground">{metric.description}</dd>
      </div>;
    })}
  </dl>;
}

export function ReportFilters({ product, view, days, warehouse, warehouses, note }: {
  product: SuiteProductId; view: string; days: ReportPeriod; warehouse?: string; warehouses?: Option[]; note?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return <ActionForm
    className="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-3.5 sm:p-4"
    onSubmit={data => startTransition(() => {
      const period = reportPeriods.find(item => String(item) === data.get('days')) ?? 30;
      router.push(suiteReportHref(product, view, period, String(data.get('warehouse') ?? '')));
    })}>
    <Field label="Reporting Period">
      <select name="days" defaultValue={days} className={selectClass}>
        {reportPeriods.map(period => <option key={period} value={period}>Last {period} days</option>)}
      </select>
    </Field>
    {warehouses && <Field label="Warehouse">
      <select name="warehouse" defaultValue={warehouse ?? ''} className={selectClass}>
        <option value="">All warehouses</option>
        {warehouses.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
      </select>
    </Field>}
    <Button type="submit" disabled={pending}>{pending ? 'Applying…' : 'Apply Filters'}</Button>
    {note && <p className="w-full text-xs leading-relaxed text-muted-foreground">{note}</p>}
  </ActionForm>;
}

export function ReportLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} className="font-medium text-primary underline underline-offset-2">{children}</Link>;
}

export function ReportStatus({ children, issue = false }: { children: ReactNode; issue?: boolean }) {
  return <span className={cn('inline-flex rounded-md px-2 py-1 text-xs font-medium capitalize',
    issue ? 'bg-destructive/10 text-destructive' : 'bg-muted text-foreground')}>{children}</span>;
}

export function statusLabel(value: string) {
  return value.replaceAll('_', ' ');
}

export function orderHref(orderNumber: string) {
  return `/dashboard?q=${encodeURIComponent(orderNumber)}`;
}

export function ReportTable<T extends object>({ rows, columns, searchKeys, searchPlaceholder, name, emptyMessage, actions }: {
  rows: T[]; columns: Column<T>[]; searchKeys?: string[]; searchPlaceholder?: string; name: string; emptyMessage: string; actions?: ReactNode;
}) {
  return <DataTable data={rows} columns={columns} pageSize={10} searchKeys={searchKeys} searchPlaceholder={searchPlaceholder}
    emptyMessage={emptyMessage} actions={<>{actions}
      <Button variant="outline" size="sm" type="button" disabled={!rows.length} onClick={() => {
        const csvColumns = columns.filter(column => column.key !== 'actions' && column.label)
          .map(column => ({ key: column.key as keyof T, label: column.label }));
        exportToCSV(rows, name, csvColumns);
      }}><Download className="mr-1.5 size-4" aria-hidden="true" />CSV</Button>
    </>} />;
}
