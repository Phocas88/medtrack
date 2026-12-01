'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/components/providers/auth-provider';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { exportToCSV } from '@/lib/csv';
import { formatNumber } from '@/lib/format';
import { migrationColumns, setupCsvHeaders, type SetupImportKind } from '@/lib/setup-csv';
import { createClient } from '@/lib/supabase/client';

const importKinds: Record<SetupImportKind, string> = {
  products: 'Products', opening: 'Opening balances', customers: 'Customers', suppliers: 'Suppliers',
  sales_orders: 'Open sales order drafts', purchase_orders: 'Open purchase order drafts',
};
type Reconciliation = {
  rows: number; stock_units: number | null; source_value: number | null; target_value: number | null;
  cost_source: string | null; posted?: number;
};
type Batch = {
  id: string; kind: SetupImportKind; status: 'staged' | 'approved' | 'applied' | 'discarded';
  errors: string[]; mapping: Record<string,string>; reconciliation: Reconciliation; created_at?: string;
};
const control = 'min-h-10 w-full rounded-md border border-input bg-background px-2 py-1';

export function MigrationWorkspace() {
  const { tenantId, role } = useAuth();
  const [kind, setKind] = useState<SetupImportKind>('products');
  const [csv, setCsv] = useState('');
  const [mapping, setMapping] = useState<Record<string,string>>({});
  const [warehouses, setWarehouses] = useState<{ id: string; name: string }[]>([]);
  const [location, setLocation] = useState('');
  const [batches, setBatches] = useState<Batch[]>([]);
  const [selection, setSelection] = useState<Batch>();
  const [acknowledged, setAcknowledged] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const requestId = useRef<string | undefined>();
  const pending = useRef(false);

  const loadBatches = useCallback(async () => {
    if (!tenantId) return;
    const db = createClient();
    const { data, error } = await db.from('migration_batches')
      .select('id,kind,status,mapping,errors,reconciliation,created_at').eq('tenant_id', tenantId)
      .order('created_at', { ascending: false }).limit(30);
    if (error) setMessage('Could not load recent migration batches.');
    else setBatches((data ?? []) as Batch[]);
  }, [tenantId]);

  useEffect(() => { void loadBatches(); }, [loadBatches]);
  useEffect(() => {
    if (!tenantId) return;
    const stop = new AbortController();
    void createClient().from('locations').select('id,name').eq('tenant_id',tenantId).eq('is_active',true)
      .order('name').abortSignal(stop.signal).then(({data}) => {
        if (!stop.signal.aborted) {
          setWarehouses(data ?? []);
          setLocation(data?.[0]?.id ?? '');
        }
      });
    return () => stop.abort();
  }, [tenantId]);

  function editSource() {
    requestId.current = undefined;
    setMessage('');
  }

  function openBatch(batch: Batch) {
    setSelection(batch);
    setAcknowledged(false);
  }

  const headings = [...new Set(setupCsvHeaders(csv).filter(Boolean))];
  const columns = migrationColumns(kind);
  const fields = [...columns.required, ...columns.optional];
  const activeMapping = Object.fromEntries(fields.map(field => [field, mapping[field] ?? (headings.includes(field) ? field : '')]));

  async function stage() {
    if (pending.current || !csv.trim()) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    requestId.current ??= crypto.randomUUID();
    try {
      const response = await fetch('/api/migration-batches', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: requestId.current, kind, location: kind === 'opening' ? location : null, mapping: activeMapping, csv }) });
      const batch = await response.json();
      if (!response.ok) setMessage(batch.error ?? 'Preview could not load.');
      else {
        openBatch({ ...batch, kind, mapping: activeMapping });
        await loadBatches();
      }
    } catch {
      setMessage('Preview did not complete. Retry the same file.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function changeBatch(action: 'approve' | 'commit' | 'discard') {
    if (pending.current || !selection) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const { data, error } = await createClient().rpc('advance_migration_batch', {
        p_id: selection.id, p_action: action, p_confirm_missing_cost: acknowledged,
      });
      if (error) setMessage(error.message);
      else {
        setSelection({ ...selection, ...data });
        await loadBatches();
      }
    } catch {
      setMessage('The request could not be confirmed. Review the batch status before retrying.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const previousMapping = batches.find(batch => batch.kind === kind && Object.keys(batch.mapping).length);
  const estimate = selection?.reconciliation;
  if (role !== 'admin' && role !== 'manager') return <p>Warehouse manager access is required.</p>;

  return <div className="space-y-5">
    <PageHeader title="Migration Center" description="Review a CSV against the warehouse before an administrator approves and posts it." />
    {message && <p role="alert" className="rounded-lg border bg-card p-3 text-sm">{message}</p>}
    <section aria-label="Stage an import" className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm font-medium">Record type
          <select className={control} value={kind} onChange={event => {
            setKind(event.target.value as SetupImportKind); setMapping({}); editSource();
          }}>{Object.entries(importKinds).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select>
        </label>
        {kind === 'opening' && <label className="space-y-1 text-sm font-medium">Warehouse<select className={control} value={location}
          onChange={event => { setLocation(event.target.value); editSource(); }}>
          {warehouses.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>}
      </div>
      <label className="block space-y-1 text-sm font-medium">Upload CSV
        <input className={control} type="file" accept=".csv,text/csv" onChange={async event => {
          const file = event.target.files?.[0];
          if (!file) return;
          if (!file.name.toLowerCase().endsWith('.csv') || file.size > 262144) { setMessage('Choose a CSV file up to 256 KiB.'); return; }
          setCsv(await file.text()); setMapping({}); editSource();
        }} />
      </label>
      <label className="block space-y-1 text-sm font-medium">CSV contents
        <textarea value={csv} className={`${control} min-h-24 resize-y font-mono`} rows={4} maxLength={262144}
          onChange={event => { setCsv(event.target.value); editSource(); }} />
      </label>
      {headings.length > 0 && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {fields.map(field => <label key={field} className="text-sm font-medium">{field.replaceAll('_',' ')}{columns.required.includes(field) ? ' *' : ''}
          <select className={control} value={activeMapping[field]} onChange={event => {
            setMapping({ ...mapping, [field]: event.target.value }); editSource();
          }}>
            <option value="">Unmapped</option>
            {headings.map(heading => <option key={heading} value={heading}>{heading}</option>)}
          </select>
        </label>)}
      </div>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || !csv.trim() || (kind === 'opening' && !location)} onClick={() => void stage()}>Stage CSV Preview</Button>
        {previousMapping && <Button type="button" variant="outline" onClick={() => {
          setMapping(Object.fromEntries(Object.entries(previousMapping.mapping).filter(([, value]) => !value || headings.includes(value))));
          editSource();
        }}>Reuse Last Mapping</Button>}
      </div>
    </section>

    {selection && estimate && <section aria-label="Selected migration batch" className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
      <h2 className="font-semibold">{importKinds[selection.kind]} · <span className="capitalize">{selection.status}</span></h2>
      <p className="text-sm">{formatNumber(estimate.rows)} {estimate.rows===1?'row':'rows'}{estimate.stock_units !== null && ` · ${formatNumber(estimate.stock_units)} stock units`}</p>
      {estimate.target_value !== null && <p className="text-sm">Source valuation {estimate.source_value === null ? 'unavailable' : formatNumber(estimate.source_value)} · Projected valuation {formatNumber(estimate.target_value)}</p>}
      {estimate.posted !== undefined && <p role="status" className="text-sm">{formatNumber(estimate.posted)} {estimate.posted===1?'row':'rows'} posted.</p>}
      {selection.errors.length > 0 && <>
        <ul className="max-h-56 list-disc space-y-1 overflow-auto pl-5 text-sm">
          {selection.errors.map((issue,index) => <li key={index}>{issue}</li>)}
        </ul>
        <Button type="button" variant="outline" onClick={() => exportToCSV(selection.errors.map(issue => ({ Issue: issue })), 'invexiqs-migration-rejects')}>Download Errors</Button>
      </>}
      {role === 'admin' && selection.status === 'staged' && selection.errors.length === 0 && estimate.cost_source === 'unavailable' && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />
          I reviewed the catalog costs. Source valuation is unavailable for this batch.
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {role === 'admin' && selection.status === 'staged' && selection.errors.length === 0 &&
          <Button type="button" disabled={busy || (estimate.cost_source === 'unavailable' && !acknowledged)} onClick={() => void changeBatch('approve')}>Approve Preview</Button>}
        {role === 'admin' && selection.status === 'approved' &&
          <Button type="button" disabled={busy} onClick={() => void changeBatch('commit')}>Post Approved Batch</Button>}
        {(selection.status === 'approved' || selection.status === 'staged') &&
          <Button type="button" variant="outline" disabled={busy} onClick={() => void changeBatch('discard')}>Discard Batch</Button>}
      </div>
    </section>}
    <section aria-label="Recent migration batches" className="space-y-2 rounded-xl border bg-card p-4 sm:p-5">
      <h2 className="font-semibold">Recent Batches</h2>
      {!batches.length && <p className="text-sm text-muted-foreground">No batches have been staged.</p>}
      <ul className="divide-y">
        {batches.map(batch => <li key={batch.id}>
          <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-sm hover:underline"
            onClick={() => openBatch(batch)}>
            <span>{importKinds[batch.kind]} · {batch.created_at ? new Date(batch.created_at).toLocaleString() : ''}</span>
            <span className="capitalize">{batch.status}</span>
          </button>
        </li>)}
      </ul>
    </section>
  </div>;
}
