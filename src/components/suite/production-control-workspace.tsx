'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatCurrency, formatUtcDateTime } from '@/lib/format';
import { createClient } from '@/lib/supabase/client';
import { ActionForm, checked, Empty, Field, formGrid, type Option, Panel, SelectOption, Submit, textField, useWorkspaceAction } from './workspace-controls';

export type Revision = { id: string; kit_id: string; revision: number; label: string; exploded: { sku: string; quantity: number }[] };
export type WorkCenter = { id: string; name: string; code: string; location_id: string; active: boolean };
export type RevisionJob = { id: string; kit_id: string; job_number: number; status: string; quantity: number; due_date: string; bom_revision_id: string | null;
  work_center_id: string | null; scheduled_start: string | null; scheduled_end: string | null;
  produced_quantity: number; scrapped_quantity: number; rework_quantity: number; material_cost: number | null; labor_cost: number | null; overhead_cost: number | null };
export type Run = { id: string; job_id: string; good: number; scrap: number; rework: number; material_cost: number; labor_cost: number; overhead_cost: number;
  consumption: { lot_number: string; quantity: number }[] };
export type Repair = { id: string; job_id: string; quantity: number; resolved_at: string | null; repaired: number | null; scrapped: number | null };

const dateTime = (data: FormData, field: string) => new Date(textField(data, field)).toISOString();

export function ProductionControlWorkspace({ kits, products, locations, centers, revisions, jobs, runs, repairs, currency }: {
  kits: (Option & { product_id: string })[]; products: Option[]; locations: Option[]; centers: WorkCenter[];
  revisions: Revision[]; jobs: RevisionJob[]; runs: Run[]; repairs: Repair[]; currency: string;
}) {
  const { busy, run } = useWorkspaceAction();
  const [finishedKit, setFinishedKit] = useState('');
  const [draftComponents, setDraftComponents] = useState([{ id: 1, product: '' }]);
  const [editCenter, setEditCenter] = useState<WorkCenter>();
  const [reschedule, setReschedule] = useState<string>();
  const kitById = new Map(kits.map(kit => [kit.id, kit]));
  const centerById = new Map(centers.map(center => [center.id, center]));
  const centerOptions = centers.filter(center => center.active).map(center => ({ id: center.id, name: `${center.code} · ${center.name}` }));
  const revisionName = (revision: Revision) => `${kitById.get(revision.kit_id)?.name ?? 'Assembly'} · Rev ${revision.revision} · ${revision.label}`;
  const money = (value: number) => formatCurrency(value, currency);
  return <div className="space-y-4">
    <Panel title="Released Bills of Materials" description="Release versioned assembly definitions with parts or released subassemblies. Work orders retain the bill they began with.">
      <ActionForm className="space-y-3" onSubmit={(data, form) => void run(async () => {
        const components = draftComponents.map(line => ({ product_id: line.product, quantity: Number(data.get(`qty-${line.id}`)),
          subassembly_revision: textField(data, `child-${line.id}`) || null }));
        checked(await createClient().rpc('release_manufacturing_bom', { p_id: crypto.randomUUID(), p_kit: finishedKit,
          p_label: textField(data, 'label'), p_components: components }));
        setDraftComponents([{ id: 1, product: '' }]); setFinishedKit(''); form.reset();
      }, 'Bill of materials revision released.')}>
        <div className={formGrid}>
          <Field label="Finished Assembly"><SelectOption name="kit" options={kits} placeholder="Select assembly" required value={finishedKit}
            onChange={event => setFinishedKit(event.target.value)} /></Field>
          <Field label="Revision Label"><Input name="label" required maxLength={80} /></Field>
        </div>
        {draftComponents.map(line => <div className="grid gap-2 rounded border p-3 sm:grid-cols-[2fr_1fr_2fr_auto] sm:items-end" key={line.id}>
          <Field label="Component SKU"><SelectOption options={products.filter(item => item.id!==kitById.get(finishedKit)?.product_id)}
            placeholder="Select component" value={line.product} required onChange={event => {
              const product = event.target.value;
              setDraftComponents(previous => previous.map(item => item.id===line.id ? { ...item, product } : item));
            }} /></Field>
          <Field label="Quantity per Unit"><Input name={`qty-${line.id}`} type="number" min="1" max="1000000" defaultValue="1" required /></Field>
          <Field label="Subassembly Revision"><SelectOption key={line.product} name={`child-${line.id}`} placeholder="Use as stocked component"
            options={revisions.filter(revision => kitById.get(revision.kit_id)?.product_id===line.product)
              .map(revision => ({ id: revision.id, name: revisionName(revision) }))} /></Field>
          <Button type="button" variant="outline" disabled={draftComponents.length===1}
            onClick={() => setDraftComponents(previous => previous.filter(item => item.id!==line.id))}>Remove</Button>
        </div>)}
        <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={draftComponents.length>=100}
          onClick={() => setDraftComponents(previous => [...previous, { id: Math.max(...previous.map(item => item.id))+1, product: '' }])}>Add Component</Button>
          <Submit busy={busy}>Release Revision</Submit></div>
      </ActionForm>
      {!!revisions.length && <ul className="space-y-2">{revisions.map(revision => <li key={revision.id}>
        <details className="rounded border p-2 text-sm"><summary className="cursor-pointer">{revisionName(revision)}</summary>
          <ul className="mt-2 space-y-1">{revision.exploded.map(part => <li key={part.sku}>{part.quantity} × {part.sku}</li>)}</ul>
        </details>
      </li>)}</ul>}
    </Panel>
    <Panel title="Work Centers and Capacity" description="Schedule work by center and warehouse. Overlapping active bookings are rejected.">
      <ActionForm key={editCenter?.id ?? 'new'} className={formGrid} onSubmit={(data, form) => void run(async () => {
        checked(await createClient().rpc('save_manufacturing_center', { p_id: editCenter?.id ?? crypto.randomUUID(),
          p_location: editCenter?.location_id ?? textField(data, 'location'), p_code: textField(data, 'code'),
          p_name: textField(data, 'name'), p_active: data.has('active') }));
        form.reset(); setEditCenter(undefined);
      }, 'Work center saved.')}>
        <Field label="Warehouse"><SelectOption name="location" options={locations} defaultValue={editCenter?.location_id} disabled={!!editCenter}
          placeholder="Select warehouse" required /></Field>
        <Field label="Work Center Code"><Input name="code" maxLength={24} defaultValue={editCenter?.code} required /></Field>
        <Field label="Work Center Name"><Input name="name" maxLength={80} defaultValue={editCenter?.name} required /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={editCenter?.active ?? true} /> Active Center</label>
        <div className="flex flex-wrap gap-2"><Submit busy={busy}>Save Work Center</Submit>
          {editCenter && <Button type="button" variant="outline" onClick={() => setEditCenter(undefined)}>Cancel Edit</Button>}</div>
      </ActionForm>
      {!!centers.length && <ul className="divide-y">{centers.map(center => <li key={center.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
        {center.code} · {center.name} · {center.active ? 'Active' : 'Inactive'}
        <Button type="button" variant="outline" size="sm" onClick={() => setEditCenter(center)}>Edit Center</Button>
      </li>)}</ul>}
      <ActionForm className={formGrid} onSubmit={(data, form) => void run(async () => {
        checked(await createClient().rpc('plan_revision_work_order', { p_id: crypto.randomUUID(),
          p_revision: textField(data, 'revision'), p_quantity: Number(data.get('quantity')), p_due: textField(data, 'due'),
          p_note: textField(data, 'note'), p_center: textField(data, 'center'), p_start: dateTime(data, 'start'), p_end: dateTime(data, 'end') }));
        form.reset();
      }, 'Revision work order scheduled.')}>
        <Field label="Bill of Materials Revision"><SelectOption name="revision" placeholder="Select revision" required
          options={revisions.map(revision => ({ id: revision.id, name: revisionName(revision) }))} /></Field>
        <Field label="Work Center"><SelectOption name="center" options={centerOptions} placeholder="Select a center" required /></Field>
        <Field label="Units Planned"><Input name="quantity" type="number" min="1" max="1000000" defaultValue="1" required /></Field>
        <Field label="Due Date"><Input name="due" type="date" required /></Field>
        <Field label="Starts (Local Time)"><Input name="start" type="datetime-local" required /></Field>
        <Field label="Ends (Local Time)"><Input name="end" type="datetime-local" required /></Field>
        <Field label="Production Note"><Input name="note" maxLength={1000} /></Field>
        <div className="self-end"><Submit busy={busy} disabled={!revisions.length || !centerOptions.length}>Schedule Work Order</Submit></div>
      </ActionForm>
    </Panel>
    <Panel title="Production Runs and Rework" description="Each run consumes components and posts finished stock at its work center warehouse.">
      {jobs.length ? <ul className="space-y-3">{jobs.map(job => {
        const started = job.status === 'in_progress';
        const remaining = job.quantity-job.produced_quantity-job.scrapped_quantity-job.rework_quantity;
        const revision = revisions.find(item => item.id===job.bom_revision_id);
        return <li className="scroll-mt-24 space-y-3 rounded border p-4 target:border-primary" key={job.id} id={`job-${job.id}`}>
          <h3 className="font-semibold">WO-{job.job_number} · {revision ? revisionName(revision) : kitById.get(job.kit_id)?.name}</h3>
          <p className="text-sm capitalize">{job.status.replaceAll('_',' ')} · {centerById.get(job.work_center_id ?? '')?.name} · Due {job.due_date}</p>
          {job.scheduled_start && job.scheduled_end && <p className="text-sm">{formatUtcDateTime(job.scheduled_start)} to {formatUtcDateTime(job.scheduled_end)}</p>}
          <p className="text-sm">{job.quantity} planned · {job.produced_quantity} produced · {job.scrapped_quantity} scrapped · {job.rework_quantity} held · {remaining} remaining</p>
          {(job.material_cost != null || job.labor_cost != null) && <p className="text-sm">Material {money(job.material_cost ?? 0)} · Labor {money(job.labor_cost ?? 0)} · Overhead {money(job.overhead_cost ?? 0)}</p>}
          {job.status === 'planned' && <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => void run(async () => {
              checked(await createClient().rpc('update_production_job', { p_id: job.id, p_action: 'start' }));
            }, 'Work order started.')}>Start Order</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setReschedule(reschedule===job.id ? undefined : job.id)}>Reschedule</Button>
          </div>}
          {reschedule === job.id && job.status === 'planned' && <ActionForm className={formGrid} onSubmit={data => void run(async () => {
            checked(await createClient().rpc('schedule_manufacturing_job', { p_job: job.id,
              p_center: textField(data, 'center'), p_start: dateTime(data, 'start'), p_end: dateTime(data, 'end') }));
            setReschedule(undefined);
          }, 'Work order rescheduled.')}>
            <Field label="New Work Center"><SelectOption options={centerOptions} name="center" placeholder="Select center" required defaultValue={job.work_center_id ?? ''} /></Field>
            <Field label="New Start"><Input name="start" type="datetime-local" required /></Field>
            <Field label="New End"><Input name="end" type="datetime-local" required /></Field>
            <Submit busy={busy}>Save New Schedule</Submit>
          </ActionForm>}
          {started && remaining>0 && <ActionForm className={formGrid} onSubmit={(data, form) => {
            if (!window.confirm('Post the production run and consume components?')) return;
            void run(async () => {
              checked(await createClient().rpc('post_manufacturing_run', { p_id: crypto.randomUUID(), p_job: job.id,
                p_good: Number(data.get('good')), p_scrap: Number(data.get('scrap')), p_rework: Number(data.get('rework')),
                p_labor: Number(data.get('labor')), p_overhead: Number(data.get('overhead')), p_note: textField(data, 'note') }));
              form.reset();
            }, 'Production run posted.');
          }}>
            <Field label="Good Units"><Input name="good" type="number" min="0" max={remaining} defaultValue="0" required /></Field>
            <Field label="Scrap Units"><Input name="scrap" type="number" min="0" max={remaining} defaultValue="0" required /></Field>
            <Field label="Units Held for Rework"><Input name="rework" type="number" min="0" max={remaining} defaultValue="0" required /></Field>
            <Field label="Run Labor Cost"><Input name="labor" type="number" min="0" step="0.01" defaultValue="0" required /></Field>
            <Field label="Run Overhead"><Input name="overhead" type="number" min="0" step="0.01" defaultValue="0" required /></Field>
            <Field label="Run Notes"><Input name="note" maxLength={500} /></Field>
            <Submit busy={busy}>Post Production Run</Submit>
          </ActionForm>}
          {repairs.filter(item => item.job_id === job.id && !item.resolved_at).map(item => <ActionForm key={item.id} className={`${formGrid} rounded border p-3`}
            onSubmit={data => void run(async () => {
              checked(await createClient().rpc('resolve_manufacturing_rework', { p_id: item.id, p_good: Number(data.get('good')),
                p_scrap: Number(data.get('scrap')), p_labor: Number(data.get('labor')), p_overhead: Number(data.get('overhead')) }));
            }, 'Rework resolved and stock posted.')}>
            <h4 className="col-span-full font-medium">Rework Hold · {item.quantity} Units</h4>
            <Field label="Repaired Units"><Input name="good" type="number" min="0" max={item.quantity} defaultValue={item.quantity} required /></Field>
            <Field label="Scrapped After Rework"><Input name="scrap" type="number" min="0" max={item.quantity} defaultValue="0" required /></Field>
            <Field label="Rework Labor"><Input name="labor" type="number" min="0" step="0.01" defaultValue="0" required /></Field>
            <Field label="Rework Overhead"><Input name="overhead" type="number" min="0" step="0.01" defaultValue="0" required /></Field>
            <Submit busy={busy}>Resolve Rework</Submit>
          </ActionForm>)}
          {runs.filter(item => item.job_id===job.id).map(item => <details className="rounded border p-2 text-sm" key={item.id}>
            <summary className="cursor-pointer">{item.good} good · {item.scrap} scrap · {item.rework} rework · {money(Number(item.material_cost)+Number(item.labor_cost)+Number(item.overhead_cost))}</summary>
            <ul className="mt-2 space-y-1">{item.consumption.map((part, index) => <li key={index}>{part.quantity} units from lot {part.lot_number}</li>)}</ul>
          </details>)}
          {['planned','in_progress'].includes(job.status) && !job.rework_quantity && <Button type="button" variant="outline" size="sm" disabled={busy}
            onClick={() => {
              if (window.confirm('Cancel the remaining work on this order?')) void run(async () => {
                checked(await createClient().rpc('update_production_job', { p_id: job.id, p_action: 'cancel' }));
              }, 'Remaining work cancelled.');
            }}>Cancel Remaining Work</Button>}
        </li>;
      })}</ul> : <Empty>No revision work orders yet.</Empty>}
    </Panel>
  </div>;
}
