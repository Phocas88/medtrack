'use client';

import { useState } from 'react';
import { ActionForm, checked, Empty, Field, formGrid, type Option, Panel, SelectOption, Submit, textField, useWorkspaceAction } from './workspace-controls';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { analyticsReportCsv, reportMetricLabels, type AnalyticsResult, type ReportMetric } from '@/lib/analytics-report';
import { createClient } from '@/lib/supabase/client';

export type SavedReport = { id: string; name: string; metrics: ReportMetric[]; group_by: string; location_id: string | null;
  product_id: string | null; lookback: number; cadence: string; email: boolean };

export function ReportBuilder({ reports, runs, products, locations, tenantId, userId }: {
  reports: SavedReport[]; runs: { id: string; report_id: string; run_date: string }[];
  products: Option[]; locations: Option[]; tenantId: string; userId: string;
}) {
  const [selected, setSelected] = useState('');
  const [result, setResult] = useState<AnalyticsResult>();
  const { busy, run } = useWorkspaceAction();
  const active = reports.find(item => item.id === selected);
  const today = new Date().toISOString().slice(0, 10);
  const defaultStart = new Date(Date.now() - (active?.lookback ?? 30) * 86400000).toISOString().slice(0, 10);
  const format = (value: number) => Number(value).toLocaleString();
  return <Panel title="Custom Inventory Reports" description="Compare historical inventory movements by warehouse, SKU, or time. Each schedule uses the last completed days in UTC.">
    <Field label="Saved Report"><SelectOption options={reports} placeholder="New report" value={selected}
      onChange={event => { setSelected(event.target.value); setResult(undefined); }} /></Field>
    <ActionForm className="space-y-3" key={active?.id ?? 'new'} onSubmit={(data, _form, submitter) => void run(async () => {
      const settings = {
        name: textField(data, 'name'), group_by: textField(data, 'group'),
        location_id: textField(data, 'warehouse') || null, product_id: textField(data, 'product') || null,
        metrics: data.getAll('metric').map(String), cadence: textField(data, 'cadence'),
        lookback: Number(data.get('lookback')), email: data.has('email'),
      };
      const db = createClient();
      const intent = (submitter as HTMLButtonElement | null)?.value;
      if (intent === 'save') {
        if (!settings.name) throw new Error('Enter a report name before saving.');
        const row = checked(await db.from('analytics_reports').upsert({
          ...settings, id: active?.id ?? crypto.randomUUID(), tenant_id: tenantId, user_id: userId,
        }).select('id').single());
        if (row) setSelected(row.id);
      }
      setResult(checked(await db.rpc('preview_analytics_report', {
        p_options: settings, p_start: textField(data, 'from'), p_end: textField(data, 'to'),
      })));
    })}>
      <div className={formGrid}>
        <Field label="Report Name"><Input name="name" maxLength={80} defaultValue={active?.name} /></Field>
        <Field label="Group Results By"><SelectOption name="group" placeholder="Choose a grouping" required
          defaultValue={active?.group_by ?? 'day'} options={[{ id: 'day', name: 'Day' }, { id: 'week', name: 'Week' }, { id: 'sku', name: 'SKU' }, { id: 'warehouse', name: 'Warehouse' }]} /></Field>
        <Field label="Warehouse"><SelectOption name="warehouse" placeholder="All warehouses" options={locations} defaultValue={active?.location_id ?? ''} /></Field>
        <Field label="Product"><SelectOption name="product" placeholder="All SKUs" options={products} defaultValue={active?.product_id ?? ''} /></Field>
        <Field label="From"><Input name="from" type="date" defaultValue={defaultStart} required /></Field>
        <Field label="Through"><Input name="to" type="date" defaultValue={today} required /></Field>
      </div>
      <fieldset className="grid gap-2 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-medium">Metrics</legend>
        {Object.entries(reportMetricLabels).map(([id, name]) => <label key={id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="metric" value={id} defaultChecked={active?.metrics.includes(id as ReportMetric) ?? true} />{name}
        </label>)}
      </fieldset>
      <div className={formGrid}>
        <Field label="Schedule"><SelectOption name="cadence" placeholder="Off" defaultValue={active?.cadence ?? 'off'}
          options={[{ id: 'off', name: 'Off' }, { id: 'daily', name: 'Daily' }, { id: 'weekly', name: 'Mondays' }]} required /></Field>
        <Field label="Scheduled Lookback Days"><Input name="lookback" type="number" min="1" max="365" defaultValue={active?.lookback ?? 30} required /></Field>
        <label className="flex items-center gap-2 text-sm"><input name="email" type="checkbox" defaultChecked={active?.email} /> Send scheduled CSV to my email</label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Submit name="intent" value="preview" busy={busy}>Run Report</Submit><Submit name="intent" value="save" variant="outline" busy={busy}>Save Report and Schedule</Submit>
        {active && <Button type="button" variant="ghost" disabled={busy} onClick={() => {
          if (!window.confirm('Delete this report and its saved runs?')) return;
          void run(async () => {
            checked(await createClient().from('analytics_reports').delete().eq('id', active.id));
            setSelected(''); setResult(undefined);
          }, 'Report deleted.');
        }}>Delete Report</Button>}
      </div>
    </ActionForm>
    {result && <div className="space-y-3">
      <h3 className="font-semibold">Report Results</h3>
      {result.rows.length ? <>
        <div className="grid gap-2 sm:grid-cols-3">{result.metrics.map(metric => <div className="rounded border p-2 text-sm" key={metric}>
          {reportMetricLabels[metric]} <strong className="block text-lg">{format(result.totals[metric])}</strong>
        </div>)}</div>
        {result.totalGroups > result.rows.length && <Empty>Showing {result.rows.length} of {result.totalGroups} groups. Narrow the report before exporting the full set.</Empty>}
        <div className="max-h-[28rem] overflow-auto"><table className="w-full text-left text-sm">
          <thead><tr className="border-b"><th className="p-2" scope="col">Group</th>
            {result.metrics.map(metric => <th scope="col" className="p-2" key={metric}>{reportMetricLabels[metric]}</th>)}</tr></thead>
          <tbody>{result.rows.map(row => <tr className="border-b" key={row.bucket}>
            <th className="p-2" scope="row">{row.bucket}</th>
            {result.metrics.map(metric => <td className="p-2 tabular-nums" key={metric}>{format(row[metric])}</td>)}
          </tr>)}</tbody>
        </table></div>
        <Button type="button" variant="outline" onClick={() => {
          const url = URL.createObjectURL(new Blob([analyticsReportCsv(result)], { type: 'text/csv' }));
          const link = document.createElement('a'); link.href = url; link.download = 'invexiqs-inventory-report.csv'; link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}>Download CSV</Button>
      </> : <Empty>No inventory movements match these filters.</Empty>}
    </div>}
    <h3 className="font-semibold">Scheduled Exports</h3>
    {runs.length ? <ul className="space-y-1 text-sm">{runs.map(row => <li key={row.id}>
      <a className="text-primary underline" href={`/api/suite/analytics/reports/${row.id}`}>{reports.find(report => report.id === row.report_id)?.name} · {row.run_date}</a>
    </li>)}</ul> : <Empty>Scheduled exports appear here after the next run.</Empty>}
  </Panel>;
}
