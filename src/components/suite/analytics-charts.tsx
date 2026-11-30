'use client';

import { useId, useState } from 'react';
import { ArrowDownRight, ArrowRight, ArrowUpRight, ChartNoAxesCombined, Download, ListFilter } from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import type { AnalyticsScope, DrillSelection } from '@/lib/analytics-explorer';
import { exportToCSV } from '@/lib/csv';
import { formatNumber } from '@/lib/format';
import { allAnalyticsMetrics, type Metric, type ReportValues, type TrendDay } from '@/lib/suite-reports';
import { cn } from '@/lib/utils';
import { reportDate, reportMetric } from './report-ui';

const shortDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const tickFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const colors = ['hsl(var(--primary))', '#c95835'];
const width = 640;
const height = 180;
const bottom = height - 5;
const top = 8;
const metricsById = new Map(allAnalyticsMetrics.map(metric => [metric.id, metric]));

type ChartSeries = { key: Exclude<keyof TrendDay, 'day'>; label: string; metricId: string };
type TrendBucket = { from: string; to: string; label: string; values: number[] };

export const reportSeries = {
  orders: [
    { key: 'orders', label: 'Orders Received', metricId: 'orders_received' },
    { key: 'shipments', label: 'Shipments Posted', metricId: 'shipments_posted' },
  ],
  units: [
    { key: 'received_units', label: 'Units Received', metricId: 'units_received' },
    { key: 'shipped_units', label: 'Units Shipped', metricId: 'units_shipped' },
  ],
  floor: [
    { key: 'tasks', label: 'Tasks Completed', metricId: 'tasks_completed' },
    { key: 'counts', label: 'Counts Approved', metricId: 'counts_approved' },
  ],
} satisfies Record<string, ChartSeries[]>;

function groupTrend(rows: TrendDay[], series: ChartSeries[], interval: number): TrendBucket[] {
  const buckets: TrendBucket[] = [];
  for (let offset = 0; offset < rows.length; offset += interval) {
    const slice = rows.slice(offset, offset + interval);
    const from = slice[0].day;
    const to = slice[slice.length - 1].day;
    const begin = shortDate.format(new Date(from));
    buckets.push({
      from, to, label: from === to ? begin : `${begin}–${shortDate.format(new Date(to))}`,
      values: series.map(item => slice.reduce((total, row) => total + row[item.key], 0)),
    });
  }
  return buckets;
}

export function AnalyticsKpis({ definitions, values, scope, onDrill }: {
  definitions: Metric[]; values: ReportValues; scope: AnalyticsScope; onDrill: (selection: DrillSelection) => void;
}) {
  return <div aria-label="Key performance indicators" className="grid min-w-0 grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-4">
    {definitions.map(metric => {
      const value = values[metric.id];
      const prior = scope.previous[metric.id];
      const delta = value != null && prior != null ? value - prior : null;
      const TrendIcon = delta == null || delta === 0 ? null : delta > 0 ? ArrowUpRight : ArrowDownRight;
      return <button key={metric.id} type="button" aria-label={`Drill into ${metric.label}`} title={metric.description}
        onClick={() => onDrill({ metric })}
        className="group flex min-w-0 flex-col rounded-xl border bg-card p-3.5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-primary/60 hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:p-4">
        <span className="flex w-full items-start justify-between gap-1.5 text-xs font-semibold leading-snug text-muted-foreground sm:text-sm">
          <span className="min-w-0 break-words">{metric.label}</span>
          <ArrowRight className="mt-px size-3.5 shrink-0 text-primary transition group-hover:translate-x-0.5" aria-hidden />
        </span>
        <strong className={cn('mt-1.5 block break-words text-xl font-semibold tracking-tight tabular-nums sm:text-2xl',
          metric.issue && (value ?? 0)>0 ? 'text-destructive' : 'text-heading')}>{reportMetric(value, metric, scope.currency)}</strong>
        <span className="mt-2 inline-flex items-center gap-0.5 text-xs tabular-nums text-muted-foreground">
          {TrendIcon && <TrendIcon className="size-3.5 shrink-0 text-primary" aria-hidden />}
          {delta == null ? Object.hasOwn(scope.previous,metric.id) ? 'Selected period' : 'Current snapshot' :
            `${delta>0 ? '+' : ''}${metric.format==='percent' ? `${formatNumber(Number(delta.toFixed(1)))} pp` : reportMetric(delta,metric,scope.currency)} vs prior`}
        </span>
      </button>;
    })}
  </div>;
}

export function AnalyticsTrend({ title, days, prior, series, onDrill }: {
  title: string; days: TrendDay[]; prior: TrendDay[]; series: ChartSeries[]; onDrill: (selection: DrillSelection) => void;
}) {
  const gradientId = useId();
  const [chosen, setChosen] = useState<number>();
  const [compare, setCompare] = useState(false);
  const [showDaily, setShowDaily] = useState(false);
  const interval = days.length > 32 ? 7 : days.length > 14 ? 2 : 1;
  const data = groupTrend(days,series,interval);
  const previous = groupTrend(prior,series,interval);
  const index = Math.max(0,Math.min(chosen ?? data.length-1,data.length-1));
  const focus = data[index];
  const earlier = previous[index];
  const maximum = Math.max(1,...data.flatMap(item => item.values),...(compare ? previous.flatMap(item => item.values) : []));
  const axis = Math.ceil(maximum / 4)*4;
  const x = (i: number) => (i + .5) * width / data.length;
  const y = (value: number) => bottom - value / axis * (bottom-top);
  const line = (items: TrendBucket[], column: number) => items.map((item,i) => `${i ? 'L' : 'M'} ${x(i)},${y(item.values[column])}`).join(' ');
  const points = line(data,0);

  function inspect(item: ChartSeries, bucket: TrendBucket, historical = false) {
    const metric = metricsById.get(item.metricId);
    if (metric) onDrill({ metric, previous: historical, from: bucket.from, to: bucket.to });
  }

  return <section className="min-w-0 rounded-xl border bg-card p-4 shadow-sm sm:p-5" aria-label={title}>
    <div className="flex flex-wrap items-start justify-between gap-2.5">
      <div>
        <h3 className="font-semibold text-heading">{title}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{interval===1 ? 'Daily activity' : `Activity in ${interval}-day groups`}</p>
      </div>
      <label className="inline-flex min-h-9 items-center gap-2 text-xs font-medium">
        <input type="checkbox" checked={compare} onChange={event => setCompare(event.target.checked)} /> Compare prior period
      </label>
    </div>
    {focus ? <>
      <figure className="mt-5 space-y-2">
        <div className="grid grid-cols-[2.4rem_minmax(0,1fr)]">
          <div className="flex h-36 flex-col justify-between pr-2 text-right text-[10px] tabular-nums text-muted-foreground sm:h-44">
            {[1,.75,.5,.25,0].map(fraction => <span key={fraction}>{tickFormat.format(axis*fraction)}</span>)}
          </div>
          <div className="relative min-w-0 border-b border-l">
            <svg aria-hidden viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="block h-36 w-full sm:h-44">
              <defs><linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={colors[0]} stopOpacity=".24" /><stop offset="100%" stopColor={colors[0]} stopOpacity=".025" />
              </linearGradient></defs>
              {[1,.75,.5,.25].map(fraction => <line key={fraction} x1="0" x2={width} y1={y(axis*fraction)} y2={y(axis*fraction)}
                className="stroke-border" vectorEffect="non-scaling-stroke" />)}
              <path d={`${points} L ${x(data.length-1)},${bottom} L ${x(0)},${bottom} Z`} fill={`url(#${gradientId})`} />
              <line x1={x(index)} x2={x(index)} y1={top} y2={bottom} className="stroke-muted-foreground/60" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
              {series.map((item,i) => <g key={item.key}>
                {compare && previous.length>0 && <path d={line(previous,i)} fill="none" stroke={colors[i]} strokeWidth="1.4"
                  strokeDasharray="4 4" opacity=".63" vectorEffect="non-scaling-stroke" />}
                <path d={line(data,i)} fill="none" stroke={colors[i]} strokeWidth="2.1" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                <circle cx={x(index)} cy={y(focus.values[i])} r="3.5" fill={colors[i]} />
              </g>)}
            </svg>
            <div className="absolute inset-0 grid" style={{gridTemplateColumns:`repeat(${data.length},minmax(0,1fr))`}}>
              {data.map((bucket,i) => <button key={bucket.from} type="button" onClick={() => setChosen(i)} onMouseEnter={() => setChosen(i)}
                onFocus={() => setChosen(i)} aria-pressed={i===index}
                aria-label={`${bucket.label}, ${series.map((item,j) => `${item.label} ${bucket.values[j]}`).join(', ')}`}
                className="h-full min-w-0 rounded-sm hover:bg-primary/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" />)}
            </div>
          </div>
        </div>
        <figcaption className="ml-[2.4rem] flex justify-between gap-2 text-[10px] text-muted-foreground">
          <span>{shortDate.format(new Date(days[0].day))}</span>
          <span>{shortDate.format(new Date(days[days.length-1].day))}</span>
        </figcaption>
      </figure>
      <div className="mt-3 flex flex-wrap items-center gap-2.5">
        <label className="flex items-center gap-1.5 text-xs font-medium">Chart Date
          <select aria-label="Chart Date" value={index} onChange={event => setChosen(Number(event.target.value))}
            className="min-h-9 rounded-md border bg-background px-2">
            {data.map((bucket,i) => <option key={bucket.from} value={i}>{bucket.label}</option>)}
          </select>
        </label>
        <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => exportToCSV(days.map(day => ({
          Date: day.day,
          ...Object.fromEntries(series.map(item => [item.label,day[item.key]])),
        })), 'invexiqs_daily_activity')}><Download className="mr-1.5 size-3.5" aria-hidden /> Daily Totals CSV</Button>
      </div>
      <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
        {series.map((item,i) => <div key={item.key} className="min-w-0 overflow-hidden rounded-lg border">
          <button type="button" className="flex min-h-11 w-full items-center gap-2 px-2.5 text-left text-xs hover:bg-muted"
            onClick={() => inspect(item,focus)} aria-label={`Drill into ${item.label} for ${focus.label}`}>
            <span className="size-2.5 shrink-0 rounded-full" style={{backgroundColor:colors[i]}} aria-hidden />
            <span className="min-w-0 flex-1 font-medium">{item.label}</span>
            <strong className="tabular-nums">{formatNumber(focus.values[i])}</strong><ArrowRight className="size-3.5" aria-hidden />
          </button>
          {compare && earlier && <button type="button" className="flex min-h-10 w-full items-center justify-between gap-2 border-t px-2.5 text-left text-xs text-muted-foreground hover:bg-muted"
            onClick={() => inspect(item,earlier,true)}>
            Prior · {earlier.label} <strong className="tabular-nums">{formatNumber(earlier.values[i])}</strong>
          </button>}
        </div>)}
      </div>
      <Button type="button" variant="ghost" size="sm" className="mt-2" aria-expanded={showDaily} onClick={() => setShowDaily(value => !value)}>
        {showDaily ? 'Hide Daily Totals' : 'View Daily Totals'}
      </Button>
      {showDaily && <div className="mt-2 max-h-64 overflow-auto rounded-lg border">
        <Table>
          <TableHeader><TableRow>
            <TableHead scope="col">Date</TableHead>
            {series.map(item => <TableHead key={item.key} scope="col" className="text-right">{item.label}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>
            {days.map(day => <TableRow key={day.day}>
              <TableCell className="whitespace-nowrap">{reportDate(day.day)}</TableCell>
              {series.map(item => <TableCell key={item.key} className="text-right">
                <button className="min-h-8 font-medium tabular-nums text-primary underline" type="button"
                  aria-label={`Drill into ${item.label} on ${reportDate(day.day)}`}
                  onClick={() => inspect(item,{ from:day.day,to:day.day,label:day.day,values:[] })}>{formatNumber(day[item.key])}</button>
              </TableCell>)}
            </TableRow>)}
          </TableBody>
        </Table>
      </div>}
    </> : <p className="mt-4 text-sm text-muted-foreground">No activity in the selected period.</p>}
  </section>;
}

export function AnalyticsBars({ title, description, items, format = formatNumber }: {
  title: string; description?: string;
  items: { key: string; label: string; value: number; active?: boolean; onSelect: () => void }[];
  format?: (value: number) => string;
}) {
  const max = Math.max(1,...items.map(item => item.value));
  return <section className="min-w-0 rounded-xl border bg-card p-4 shadow-sm sm:p-5" aria-label={title}>
    <div className="flex items-start gap-2">
      <ListFilter className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
      <div>
        <h3 className="font-semibold text-heading">{title}</h3>
        {description && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>}
      </div>
    </div>
    {items.length ? <div className="mt-3 space-y-1.5">
      {items.map(item => <button key={item.key} type="button" onClick={item.onSelect} aria-pressed={item.active}
        className={cn('block min-h-12 w-full min-w-0 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary',item.active && 'bg-primary/10')}>
        <span className="mb-1.5 flex min-w-0 items-center justify-between gap-2">
          <span className="min-w-0 break-words font-medium">{item.label}</span>
          <strong className="shrink-0 tabular-nums">{format(item.value)}</strong>
        </span>
        <span className="block h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
          <span className="block h-full rounded-full bg-primary/80" style={{width:`${Math.max(0,item.value/max)*100}%`}} />
        </span>
      </button>)}
    </div> : <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><ChartNoAxesCombined className="size-4" aria-hidden /> No records in this view.</p>}
  </section>;
}

const agingColors = ['#7350ad', '#36878d', '#c95835'];

export function AnalyticsDistribution({ title, items }: {
  title: string; items: { key: string; label: string; value: number; onSelect: () => void }[];
}) {
  const total = items.reduce((sum,item) => sum+item.value,0);
  let position = 0;
  const segments = items.flatMap((item,i) => {
    const end = position + 100 * item.value / Math.max(total,1);
    const stop = item.value > 0 ? [`${agingColors[i]} ${position}% ${end}%`] : [];
    position = end;
    return stop;
  });
  return <section className="min-w-0 rounded-xl border bg-card p-4 shadow-sm sm:p-5" aria-label={title}>
    <h3 className="font-semibold text-heading">{title}</h3>
    <p className="mt-1 text-xs text-muted-foreground">Select an age band to inspect its open sales orders.</p>
    <div className="mx-auto mt-4 grid size-32 place-items-center rounded-full bg-muted sm:size-36"
      style={segments.length ? {backgroundImage:`conic-gradient(${segments.join(',')})`} : undefined}>
      <div className="grid size-[73%] place-content-center rounded-full bg-card text-center">
        <strong className="text-2xl font-semibold tabular-nums text-heading">{formatNumber(total)}</strong>
        <span className="text-xs text-muted-foreground">Open orders</span>
      </div>
    </div>
    <div className="mt-3 space-y-1">
      {items.map((item,i) => <button key={item.key} type="button" onClick={item.onSelect}
        className="flex min-h-10 w-full items-center gap-2 rounded-md px-2 text-left text-xs font-medium hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
        <span className="size-2.5 shrink-0 rounded-full" style={{backgroundColor:agingColors[i]}} aria-hidden />
        <span className="flex-1">{item.label}</span><strong className="tabular-nums">{formatNumber(item.value)}</strong>
        <ArrowRight className="size-3.5 shrink-0 text-primary" aria-hidden />
      </button>)}
    </div>
  </section>;
}
