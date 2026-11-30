'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, ChevronLeft, ChevronRight, Download, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { drillSource, type AnalyticsScope, type DrillResult, type DrillRow, type DrillSelection } from '@/lib/analytics-explorer';
import { exportToCSV } from '@/lib/csv';
import { formatNumber } from '@/lib/format';
import { analyticsMetrics } from '@/lib/suite-reports';
import { createClient } from '@/lib/supabase/client';
import { reportDate, reportMetric, ReportStatus, statusLabel } from './report-ui';

const pageSize = 40;
const ratioColumns: Record<string, [string, string]> = {
  fill_rate: ['Units Shipped', 'Units Ordered'],
  shipped_on_time: ['Met 2-Day Target', 'Orders Measured'],
  count_accuracy: ['Matching Lines', 'Counted Lines'],
};

const sourceNames: Record<DrillRow['kind'], string> = {
  lot: 'lot', product: 'product', order: 'order', shipment: 'sales order', exception: 'sales order',
  count: 'count document', purchase: 'purchase order', task: 'floor task',
};

export function useAnalyticsDrill() {
  const [selection, setSelection] = useState<DrillSelection>();
  const trigger = useRef<HTMLElement>();
  function open(next: DrillSelection) {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    setSelection(next);
  }
  return {
    open,
    panel: { selection, close: () => setSelection(undefined), restoreFocus: () => trigger.current?.focus() },
  };
}

export function AnalyticsDrill({ selection, scope, close, restoreFocus }: {
  selection: DrillSelection | undefined; scope: AnalyticsScope; close: () => void; restoreFocus: () => void;
}) {
  return <Dialog open={!!selection} onOpenChange={open => { if (!open) close(); }}>
    <DialogContent onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}
      className="max-h-[95dvh] w-[calc(100%-1.25rem)] max-w-6xl overflow-y-auto rounded-xl p-4 sm:p-6">
      <DialogHeader className="pr-5">
        <DialogTitle>{selection?.metric.label ?? 'Source Records'}</DialogTitle>
        <DialogDescription>{selection?.metric.description ?? 'Records for the selected metric.'}</DialogDescription>
      </DialogHeader>
      {selection && <RecordExplorer key={JSON.stringify(selection)} selection={selection} scope={scope} />}
    </DialogContent>
  </Dialog>;
}

function RecordExplorer({ selection, scope }: { selection: DrillSelection; scope: AnalyticsScope }) {
  const { metric } = selection;
  const [previous, setPrevious] = useState(selection.previous ?? false);
  const [chartFilter, setChartFilter] = useState(true);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const [response, setResponse] = useState<{ key: string; data?: DrillResult }>();

  const historical = Object.hasOwn(scope.previous, metric.id);
  const singlePeriod = chartFilter && !!selection.from;
  const start = singlePeriod ? selection.from! : previous ? scope.previous_start : scope.start;
  const end = singlePeriod ? selection.to ?? start : previous ? scope.previous_end : scope.end;
  const segment = chartFilter ? selection.segment?.key : undefined;
  const allWarehouses = analyticsMetrics.fulfillment.some(item => item.id === metric.id) || metric.id === 'committed_units';
  const location = allWarehouses ? undefined : scope.warehouseId;
  const requestKey = [previous, start, end, segment, search, page, retry].join('|');

  useEffect(() => {
    const controller = new AbortController();
    const db = createClient();
    async function collect() {
      const result = await db.rpc('suite_analytics_explore', {
        p_days: scope.days, p_location: location ?? null, p_metric: metric.id, p_previous: previous,
        p_from: historical ? start : null, p_to: historical ? end : null,
        p_segment: segment ?? null, p_search: search || null, p_offset: page * pageSize,
      }).abortSignal(controller.signal);
      if (!controller.signal.aborted) setResponse({ key: requestKey, data: result.error ? undefined : result.data as DrillResult });
    }
    void collect().catch(() => {
      if (!controller.signal.aborted) setResponse({ key: requestKey });
    });
    return () => controller.abort();
  }, [scope.days, location, metric.id, previous, historical, start, end, segment, search, page, requestKey]);

  const result = response?.key === requestKey ? response.data : undefined;
  const loading = response?.key !== requestKey;
  const ratio = ratioColumns[metric.id];
  const recordValue = (row: DrillRow) => {
    if (metric.id === 'shipped_on_time') return row.amount ? 'Yes' : 'No';
    return ratio ? formatNumber(row.amount) : reportMetric(row.amount, metric, scope.currency);
  };

  return <div className="min-w-0 space-y-3.5">
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="rounded-full border bg-muted px-2.5 py-1 font-medium">
        {location ? scope.warehouseName : 'All warehouses'}
      </span>
      <span className="rounded-full border bg-muted px-2.5 py-1 font-medium">
        {historical ? (start === end ? reportDate(start) : `${reportDate(start)} – ${reportDate(end)}`) : 'Current snapshot'}
      </span>
      {segment && <span className="rounded-full border bg-muted px-2.5 py-1 font-medium">{selection.segment?.label}</span>}
      {chartFilter && (selection.from || selection.segment) && <Button type="button" size="sm" variant="ghost" onClick={() => {
        setChartFilter(false);
        setPage(0);
      }}>Clear Chart Filter</Button>}
    </div>
    <div className="flex flex-wrap items-end gap-2">
      {historical && !singlePeriod && <label className="grid gap-1 text-xs font-medium">Comparison Period
        <select value={previous ? 'previous' : 'current'} className="min-h-10 rounded-md border bg-background px-3 text-sm"
          onChange={event => { setPrevious(event.target.value === 'previous'); setPage(0); }}>
          <option value="current">Current Period</option><option value="previous">Previous Period</option>
        </select>
      </label>}
      <form className="flex min-w-0 flex-1 items-end gap-2" onSubmit={event => {
        event.preventDefault();
        setSearch(String(new FormData(event.currentTarget).get('search') ?? '').trim());
        setPage(0);
      }}>
        <label className="grid min-w-0 flex-1 gap-1 text-xs font-medium">Search Source Records
          <Input name="search" type="search" maxLength={120} className="h-10" placeholder="Search by reference, product, or status" />
        </label>
        <Button type="submit" variant="outline" size="icon" aria-label="Apply record search"><Search className="size-4" aria-hidden /></Button>
      </form>
      <Button type="button" variant="outline" disabled={!result?.rows.length} onClick={() => {
        if (!result) return;
        exportToCSV(result.rows.map(row => ({
          Reference: row.reference, Record: row.label, Warehouse: row.warehouse, Date: row.day,
          Status: row.status, [ratio?.[0] ?? metric.label]: row.amount, ...(ratio && { [ratio[1]]: row.base }), Details: row.detail,
        })), `invexiqs_${metric.id}_page_${page + 1}`);
      }}><Download aria-hidden className="mr-2 size-4" />Page CSV</Button>
    </div>
    {loading && <p role="status" className="rounded-lg border bg-muted/25 p-5 text-sm text-muted-foreground">Loading source records…</p>}
    {!loading && !result && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border p-4 text-sm">
      Couldn’t load source records. <Button type="button" size="sm" variant="outline" onClick={() => setRetry(value => value + 1)}>Retry</Button>
    </div>}
    {result && <>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/35 px-3 py-2.5">
        <p className="text-sm"><strong className="text-heading">{reportMetric(result.value, metric, scope.currency)}</strong> <span className="text-muted-foreground">in this selection</span></p>
        <p className="text-xs tabular-nums text-muted-foreground">
          {result.total ? `${formatNumber(page * pageSize + 1)}–${formatNumber(page * pageSize + result.rows.length)} of ` : ''}
          {formatNumber(result.total)} source records
        </p>
      </div>
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader className="bg-muted/35">
            <TableRow>
              {['Source Record', 'Description', 'Warehouse', 'Date', 'Status', ratio?.[0] ?? 'Contribution', ...(ratio ? [ratio[1]] : [])]
                .map(label => <TableHead key={label} scope="col" className="h-10 whitespace-nowrap">{label}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {!result.rows.length && <TableRow><TableCell colSpan={ratio ? 7 : 6} className="p-5 text-sm text-muted-foreground">No records match this selection.</TableCell></TableRow>}
            {result.rows.map(row => <TableRow key={row.key}>
              <TableCell className="min-w-36 break-words">
                <Link href={drillSource(row)} aria-label={`Open ${sourceNames[row.kind]} ${row.reference}`}
                  className="inline-flex items-start gap-1 font-semibold text-primary underline underline-offset-2">
                  {row.reference}<ArrowUpRight className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                </Link>
              </TableCell>
              <TableCell className="min-w-40 max-w-xs">
                <div className="font-medium">{row.label}</div>
                {row.detail && <div className="mt-1 break-words text-xs text-muted-foreground">{row.detail}</div>}
              </TableCell>
              <TableCell className="min-w-28">{row.warehouse ?? '—'}</TableCell>
              <TableCell className="whitespace-nowrap">{reportDate(row.day)}</TableCell>
              <TableCell>{row.status ? <ReportStatus>{statusLabel(row.status)}</ReportStatus> : '—'}</TableCell>
              <TableCell className="whitespace-nowrap text-right tabular-nums">{recordValue(row)}</TableCell>
              {ratio && <TableCell className="whitespace-nowrap text-right tabular-nums">{formatNumber(row.base ?? 0)}</TableCell>}
            </TableRow>)}
          </TableBody>
        </Table>
      </div>
      {result.total > pageSize && <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(value => value - 1)}>
          <ChevronLeft aria-hidden className="mr-1 size-4" /> Previous Page
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={(page + 1) * pageSize >= result.total} onClick={() => setPage(value => value + 1)}>
          Next Page <ChevronRight aria-hidden className="ml-1 size-4" />
        </Button>
      </div>}
    </>}
  </div>;
}
