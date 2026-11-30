'use client';

import Link from 'next/link';
import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { allAnalyticsMetrics, analyticsMetrics, type ReportValues } from '@/lib/suite-reports';
import type { AnalyticsScope } from '@/lib/analytics-explorer';
import { AnalyticsDrill,useAnalyticsDrill } from './analytics-drill';
import { AnalyticsKpis } from './analytics-charts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  ActionForm, checked, Empty, Field, Panel, SelectOption, Submit, textField, useWorkspaceAction,
} from './workspace-controls';

type Dashboard = { id: string; name: string; metrics: string[] };
type Preference = { cadence: string; email_delivery: boolean; csv_export: boolean };
type Export = { export_id: string; report_date: string };

export function AnalyticsWorkspace({ dashboards, metrics, preference, exports, tenantId, userId, scope }: {
  dashboards: Dashboard[]; metrics: ReportValues; preference: Preference | null;
  exports: Export[]; scope: AnalyticsScope; tenantId: string; userId: string;
}) {
  const drill = useAnalyticsDrill();
  const { busy, run } = useWorkspaceAction();
  const [selected, setSelected] = useState(dashboards[0]?.id ?? '');
  const active = dashboards.find(dashboard => dashboard.id === selected);
  return <div className="space-y-4">
    <Panel title="My Dashboards" description="Save a set of KPIs for your role. Values use the reporting filters above.">
      <Field label="Dashboard">
        <SelectOption options={dashboards} placeholder="New dashboard" value={selected} onChange={event => setSelected(event.target.value)} />
      </Field>
      <AnalyticsKpis values={metrics} scope={scope} onDrill={drill.open} definitions={allAnalyticsMetrics.filter(metric =>
        active ? active.metrics.includes(metric.id) : ['inventory_value','orders_shipped','count_accuracy','late_purchase_orders'].includes(metric.id))} />
      <ActionForm key={active?.id ?? 'new'} className="space-y-3" onSubmit={(data, form) => void run(async () => {
        const name = textField(data, 'name');
        const chosen = data.getAll('metric').map(String);
        if (!chosen.length) throw new Error('Choose at least one metric.');
        const db = createClient();
        const saved = active
          ? await db.from('analytics_dashboards').update({ name, metrics: chosen }).eq('id', active.id).select('id').single()
          : await db.from('analytics_dashboards').insert({ tenant_id: tenantId, user_id: userId, name, metrics: chosen }).select('id').single();
        const row = checked(saved);
        if (row) setSelected(row.id);
        if (!active) form.reset();
      }, 'Dashboard saved.')}>
        <Field label="Dashboard Name"><Input name="name" defaultValue={active?.name} maxLength={80} required /></Field>
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-medium">Metrics</legend>
          {Object.entries(analyticsMetrics).map(([group, definitions]) => <details key={group} className="rounded-lg border bg-muted/20 p-3">
            <summary className="min-h-9 cursor-pointer py-1 text-sm font-semibold">
              {{ inventory: 'Inventory', fulfillment: 'Fulfillment', inbound: 'Inbound', floor: 'Counts & Labor' }[group]}
            </summary>
            <div className="space-y-2.5 pt-1">
              {definitions.map(metric => <label key={metric.id} className="flex items-start gap-2 text-sm">
                <input className="mt-1" type="checkbox" name="metric" value={metric.id} defaultChecked={active?.metrics.includes(metric.id) ?? false} />
                {metric.label}
              </label>)}
            </div>
          </details>)}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Submit busy={busy}>Save Dashboard</Submit>
          {active && <Button variant="outline" type="button" disabled={busy} onClick={() => void run(async () => {
            checked(await createClient().from('analytics_dashboards').delete().eq('id', active.id));
            setSelected('');
          }, 'Dashboard removed.')}>Delete Dashboard</Button>}
        </div>
      </ActionForm>
    </Panel>
    <Panel title="Scheduled Reports" description="Schedule your warehouse exceptions report at 07:00 UTC. Weekly reports run on Mondays.">
      <ActionForm className="space-y-3" onSubmit={data => void run(async () => {
        checked(await createClient().rpc('set_analytics_delivery', {
          p_cadence: textField(data, 'cadence') || null, p_email: data.has('email'), p_csv: data.has('csv'),
        }));
      }, 'Schedule saved.')}>
        <Field label="Schedule"><SelectOption options={[{ id: 'daily', name: 'Daily' }, { id: 'weekly', name: 'Weekly' }]}
          placeholder="Off" name="cadence" defaultValue={preference?.cadence ?? ''} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="email" defaultChecked={preference?.email_delivery} /> Email my reports</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="csv" defaultChecked={preference?.csv_export} /> Save a CSV and attach it when email is enabled</label>
        <Submit busy={busy}>Save Schedule</Submit>
      </ActionForm>
      <h3 className="font-medium">Recent Exports</h3>
      {exports.length ? <ul className="space-y-2">{exports.map(row => <li key={row.export_id}>
        <a href={`/api/suite/analytics/exports/${row.export_id}`} className="text-sm font-semibold text-primary underline">Download report for {row.report_date}</a>
      </li>)}</ul> : <Empty>CSV reports appear here after the next scheduled run.</Empty>}
      <Link href="/analytics-digests" className="text-sm font-semibold text-primary underline">View In-app Digest History</Link>
    </Panel>
    <AnalyticsDrill scope={scope} {...drill.panel} />
  </div>;
}
