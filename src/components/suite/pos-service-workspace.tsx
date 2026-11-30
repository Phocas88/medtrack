'use client';

import { useState, useRef } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { exportToCSV } from '@/lib/csv';
import { formatCurrency, formatUtcDateTime } from '@/lib/format';
import { createClient } from '@/lib/supabase/client';
import { ActionForm, checked, Empty, Field, formGrid, type Option, Panel, postJson, SelectOption, Submit, textField, useWorkspaceAction } from './workspace-controls';

type Receipt = { saleId: string; reference: string; payment: 'cash' | 'card'; lines: { id: string; sku: string; lot: string; quantity: number }[] };
type RegisterReturn = { id: string; payment_method: 'cash' | 'card'; amount: number; status: string; replacement_sale_id: string | null };
type Settlement = { shift_id: string; register_id: string; closed_at: string; expected_cash: number; counted_cash: number; cash_variance: number;
  reference: string | null; card_sales: number; card_refunds: number; card_refunds_due: number; settled_net: number | null; fees: number | null;
  cash_sales: number; cash_refunds: number; drawer_adjustments: number };

export function PosServiceWorkspace({ registers, staff, assignments, sales, openShifts, returns, settlements, products, currency, admin }: {
  registers: Option[]; staff: Option[]; assignments: { register_id: string; user_id: string }[];
  sales: Option[]; openShifts: Option[]; returns: RegisterReturn[]; settlements: Settlement[]; products: Option[]; currency: string; admin: boolean;
}) {
  const { busy, run } = useWorkspaceAction();
  const [receipt, setReceipt] = useState<Receipt>();
  const [exchange, setExchange] = useState(false);
  const operationId = useRef('');
  const [last, setLast] = useState<{ amount: number; method: string; status: string; exchange_receipt?: { change: number; ref: string } }>();
  const employeeNames = new Map(staff.map(item => [item.id, item.name]));
  const registerNames = new Map(registers.map(item => [item.id, item.name]));
  const money = (amount: number) => formatCurrency(amount, currency);
  return <div className="space-y-4">
    {admin && <Panel title="Cashier Permissions" description="Assign staff to particular registers. Managers handle discounts, refunds, and closeouts.">
      <ActionForm className={formGrid} onSubmit={data => void run(async () => {
        checked(await createClient().rpc('set_pos_register_operator', { p_register: textField(data, 'register'), p_user: textField(data, 'user'), p_allow: true }));
      }, 'Cashier assigned.')}>
        <Field label="Register"><SelectOption name="register" options={registers} placeholder="Select register" required /></Field>
        <Field label="Staff Member"><SelectOption name="user" options={staff} placeholder="Select staff member" required /></Field>
        <div className="self-end"><Submit busy={busy}>Assign Cashier</Submit></div>
      </ActionForm>
      {!!assignments.length && <ul className="divide-y text-sm">{assignments.map(assignment =>
        <li key={`${assignment.register_id}-${assignment.user_id}`} className="flex flex-wrap items-center gap-2 py-2">
          <span>{employeeNames.get(assignment.user_id) ?? 'Staff user'} · {registerNames.get(assignment.register_id)}</span>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
            checked(await createClient().rpc('set_pos_register_operator', { p_register: assignment.register_id, p_user: assignment.user_id, p_allow: false }));
          }, 'Register access removed.')}>Remove</Button>
        </li>)}</ul>}
    </Panel>}
    <Panel title="Returns, Refunds, and Exchanges" description="Find a receipt, inspect the returned units, and refund the original tender. A cash exchange can post its replacement in the same transaction.">
      <ActionForm className="flex flex-wrap items-end gap-2" onSubmit={data => void run(async () => {
        const loaded = checked(await createClient().rpc('pos_return_receipt', { p_sale: textField(data, 'sale') }));
        if (!loaded) throw new Error('Receipt unavailable.');
        operationId.current = crypto.randomUUID();
        setReceipt(loaded); setExchange(false); setLast(undefined);
      })}>
        <Field label="Original Receipt"><SelectOption name="sale" options={sales} placeholder="Select a completed sale" required /></Field>
        <Submit busy={busy}>Find Sale</Submit>
      </ActionForm>
      {receipt && <ActionForm className="space-y-3" key={receipt.saleId} onSubmit={data => {
        if (!window.confirm('Post this inspected return?')) return;
        void run(async () => {
          const lines = receipt.lines.map(line => ({ shipment_line_id: line.id, quantity: Number(data.get(line.id)),
            disposition: textField(data, `disposition-${line.id}`) })).filter(line => line.quantity>0);
          const replacement = exchange ? [{ lineType: 'product', productId: textField(data, 'replacement'),
            quantity: Number(data.get('replacementQty')) }] : null;
          const result = checked(await createClient().rpc('post_pos_return', { p_id: operationId.current, p_sale: receipt.saleId,
            p_shift: textField(data, 'shift'), p_lines: lines, p_reason: textField(data, 'reason'),
            p_replacement: replacement, p_tendered: exchange ? Number(data.get('tendered')) : null }));
          setLast({ amount: result.amount, method: result.payment_method, status: result.status, exchange_receipt: result.exchange_receipt });
          setReceipt(undefined);
        }, 'Return posted.');
      }}>
        <h3 className="break-all font-semibold">{receipt.reference}</h3>
        {receipt.lines.filter(line => line.quantity>0).map(line => <div key={line.id} className="grid items-end gap-2 rounded border p-2 sm:grid-cols-[2fr_1fr_1fr]">
          <p className="break-all text-sm">{line.sku} · Lot {line.lot} · {line.quantity} eligible</p>
          <Field label="Quantity"><Input name={line.id} type="number" min="0" max={line.quantity} defaultValue="0" /></Field>
          <Field label="Disposition"><SelectOption name={`disposition-${line.id}`} placeholder="Choose disposition" defaultValue="restock" options={[
            { id: 'restock', name: 'Restock' }, { id: 'quarantine', name: 'Quarantine' }, { id: 'discard', name: 'Discard' },
          ]} /></Field>
        </div>)}
        <div className={formGrid}>
          <Field label="Refund Shift"><SelectOption name="shift" options={openShifts} placeholder="Select open shift" required /></Field>
          <Field label="Reason"><Input name="reason" required maxLength={500} /></Field>
          {receipt.payment === 'cash' && <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={exchange} onChange={event => setExchange(event.target.checked)} /> Sell a replacement as a cash exchange
          </label>}
        </div>
        {exchange && <div className={formGrid}>
          <Field label="Replacement SKU"><SelectOption name="replacement" options={products} placeholder="Select replacement" required /></Field>
          <Field label="Replacement Quantity"><Input name="replacementQty" type="number" min="1" defaultValue="1" required /></Field>
          <Field label="Additional Cash Tendered"><Input name="tendered" type="number" min="0" step="0.01" defaultValue="0" required /></Field>
        </div>}
        <Submit busy={busy} disabled={!receipt.lines.some(line => line.quantity>0)}>{exchange ? 'Post Cash Exchange' : 'Post Return'}</Submit>
      </ActionForm>}
      {last && <p className="rounded border p-3 text-sm" role="status">
        {last.exchange_receipt ? `Exchange ${last.exchange_receipt.ref} · Cash change ${money(last.exchange_receipt.change)}`
          : last.method === 'cash' ? `Cash refund ${money(last.amount)}` : `Card refund of ${money(last.amount)} is ready for processing below.`}
      </p>}
      <h3 className="font-semibold">Card Refunds to Process</h3>
      {returns.some(item => item.status === 'refund_due') ? <ul className="divide-y">{returns.filter(item => item.status === 'refund_due').map(item =>
        <li key={item.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
          <span>{money(item.amount)} · Reference {item.id.slice(0, 8)}</span>
          <Button type="button" size="sm" disabled={busy} onClick={() => {
            if (!window.confirm(`Refund ${money(item.amount)} to the original card?`)) return;
            void run(async () => {
              const result = await postJson<{ status: string }>('/api/pos/returns', { id: item.id });
              if (result.status === 'refunded') toast.success('Stripe confirmed the refund.');
              else toast.info('The refund is awaiting Stripe confirmation.');
            });
          }}>Process or Check Refund</Button>
        </li>)}</ul> : <Empty>There are no outstanding card refunds.</Empty>}
    </Panel>
    <Panel title="Drawer Activity and Settlement Reconciliation" description="Record cash paid in or out and compare a closed shift with the provider settlement.">
      <ActionForm className={formGrid} onSubmit={(data, form) => void run(async () => {
        checked(await createClient().rpc('record_pos_drawer_entry', {
          p_id: crypto.randomUUID(), p_shift: textField(data, 'shift'),
          p_amount: Number(data.get('amount'))*(textField(data, 'direction') === 'out' ? -1 : 1), p_reason: textField(data, 'reason'),
        }));
        form.reset();
      }, 'Cash drawer entry recorded.')}>
        <Field label="Open Shift"><SelectOption name="shift" options={openShifts} placeholder="Select shift" required /></Field>
        <Field label="Drawer Entry"><SelectOption name="direction" placeholder="Select direction" required options={[{ id: 'in', name: 'Cash Paid In' }, { id: 'out', name: 'Cash Paid Out' }]} /></Field>
        <Field label="Cash Amount"><Input name="amount" type="number" min="0.01" step="0.01" required /></Field>
        <Field label="Cash Entry Reason"><Input name="reason" maxLength={250} required /></Field>
        <Submit busy={busy}>Record Drawer Entry</Submit>
      </ActionForm>
      {settlements.length ? <>
        <Button type="button" variant="outline" size="sm" onClick={() => exportToCSV(settlements.map(row => ({
          Register: registerNames.get(row.register_id), Closed: row.closed_at, 'Expected Cash': row.expected_cash, 'Counted Cash': row.counted_cash,
          'Cash Variance': row.cash_variance, 'Card Sales': row.card_sales, 'Card Refunds': row.card_refunds, 'Pending Card Refunds': row.card_refunds_due,
          'Card Payout': row.settled_net, 'Processing Fees': row.fees, Settlement: row.reference,
        })), 'register-reconciliation')}>Export Reconciliation</Button>
        <ul className="space-y-2">{settlements.map(row => <li key={row.shift_id} className="space-y-2 rounded border p-3 text-sm">
          <h3 className="font-semibold">{registerNames.get(row.register_id)} · {formatUtcDateTime(row.closed_at)}</h3>
          <p>Cash variance {money(row.cash_variance)} · Net card sales {money(Number(row.card_sales)-Number(row.card_refunds))}</p>
          {row.settled_net != null && <p>Settlement {row.reference} · Variance {money(Number(row.settled_net)+Number(row.fees)-Number(row.card_sales)+Number(row.card_refunds))}</p>}
          {Number(row.card_refunds_due)>0 ? <p>Pending card refunds {money(row.card_refunds_due)}</p> : <details>
            <summary className="cursor-pointer text-primary">Record Provider Settlement</summary>
            <ActionForm className={formGrid} onSubmit={data => void run(async () => {
              checked(await createClient().rpc('record_pos_settlement', { p_shift: row.shift_id, p_received: Number(data.get('received')),
                p_fees: Number(data.get('fees')), p_reference: textField(data, 'reference') }));
            }, 'Settlement recorded.')}>
              <Field label="Provider Payout"><Input name="received" type="number" step="0.01" defaultValue={row.settled_net ?? ''} required /></Field>
              <Field label="Fees"><Input name="fees" type="number" min="0" step="0.01" defaultValue={row.fees ?? 0} required /></Field>
              <Field label="Settlement Reference"><Input name="reference" maxLength={120} defaultValue={row.reference ?? ''} required /></Field>
              <Submit busy={busy}>Save Settlement</Submit>
            </ActionForm>
          </details>}
        </li>)}</ul>
      </> : <Empty>No closed shifts to reconcile.</Empty>}
    </Panel>
  </div>;
}
