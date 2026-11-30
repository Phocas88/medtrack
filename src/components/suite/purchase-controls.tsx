'use client';

import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { exportToCSV } from '@/lib/csv';
import { formatCurrency } from '@/lib/format';
import { createClient } from '@/lib/supabase/client';
import { ActionForm, checked, Empty, Field, formGrid, Panel, selectClass, SelectOption, Submit, textField, useWorkspaceAction } from './workspace-controls';

export type ApprovalStep = { label: string; approver_role: string; minimum_amount: number };
export type PurchaseForInvoice = {
  id: string; po_number: string; supplier: string;
  lines: { id: string; sku: string; quantity_received: number; unit_cost: number }[];
};
type Difference = { po_line_id: string; sku: string; quantity: number; received_available: number; ordered_available: number; invoiced_price: number; po_price: number };
export type SupplierInvoice = {
  id: string; po_id: string; supplier_id: string; invoice_number: string; invoice_date: string; due_date: string; subtotal: number; tax: number;
  currency: string; status: string; note: string | null; approval_reason: string | null;
  differences: Difference[]; lines: { po_line_id: string; quantity: number; unit_cost: number }[];
};
type PendingOrder = { id: string; po_number: string; approval_round: number; approval_steps: {
  round: number; step: number; label: string; approver_role: string; decision: string | null;
}[] };

export function PurchaseControls({ admin, steps, purchases, invoices, pending }: {
  admin: boolean; steps: ApprovalStep[]; purchases: PurchaseForInvoice[]; invoices: SupplierInvoice[]; pending: PendingOrder[];
}) {
  const [draft, setDraft] = useState(steps);
  const [poId, setPoId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const { busy, run } = useWorkspaceAction();
  const purchase = purchases.find(po => po.id === poId);
  const editInvoice = invoices.find(invoice => invoice.id === invoiceId);
  const billedLines = new Map(editInvoice?.lines.map(line => [line.po_line_id, line]));
  function editStep(index: number, patch: Partial<ApprovalStep>) {
    setDraft(previous => previous.map((step, i) => i === index ? { ...step, ...patch } : step));
  }
  return <div className="space-y-4">
    <Panel title="Approval Workflow" description="New purchase orders receive a copy of the approval steps that match their subtotal. Each step requires a separate approver.">
      {admin && <ActionForm className="space-y-3" onSubmit={() => void run(async () => {
        checked(await createClient().rpc('set_purchase_approval_steps', { p_steps: draft }));
      }, 'Approval workflow saved.')}>
        {draft.map((step, index) => <div key={index} className="grid items-end gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]">
          <Field label={`Step ${index + 1} Name`}><Input value={step.label} maxLength={60} required
            onChange={event => editStep(index, { label: event.target.value })} /></Field>
          <Field label="Approver"><select className={selectClass} value={step.approver_role}
            onChange={event => editStep(index, { approver_role: event.target.value })}>
            <option value="manager">Manager or Admin</option><option value="admin">Admin Only</option>
          </select></Field>
          <Field label="Minimum Subtotal"><Input type="number" min="0" step="0.01" required value={step.minimum_amount}
            onChange={event => editStep(index, { minimum_amount: Number(event.target.value) })} /></Field>
          <Button type="button" variant="outline" onClick={() => setDraft(previous => previous.filter((_, i) => i !== index))}>Remove</Button>
        </div>)}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={draft.length>=10}
            onClick={() => setDraft(previous => [...previous, { label: '', approver_role: 'manager', minimum_amount: 0 }])}>Add Step</Button>
          <Submit busy={busy}>Save Workflow</Submit>
        </div>
      </ActionForm>}
      {!admin && <ol className="ml-5 list-decimal space-y-1 text-sm">{steps.map((step, index) => <li key={index}>{step.label} · {step.approver_role}</li>)}</ol>}
      <h3 className="font-semibold">Awaiting Approval</h3>
      {pending.length ? <ul className="divide-y">{pending.map(order => {
        const current = order.approval_steps.filter(step => step.round === order.approval_round && !step.decision).toSorted((a, b) => a.step - b.step)[0];
        return <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={order.id}>
          <Link className="text-sm font-medium text-primary underline" href={`/purchase-orders?po=${order.id}`}>{order.po_number}</Link>
          <span className="text-sm">{current ? `${current.label} · ${current.approver_role}` : 'Standard approval'}</span>
        </li>;
      })}</ul> : <Empty>No purchase orders are awaiting approval.</Empty>}
    </Panel>
    <Panel title="Supplier Invoice Matching" description="Compare the invoice with the order and the remaining received quantity before handing the bill to accounting.">
      <Field label="Purchase Order">
        <SelectOption options={purchases.map(po => ({ id: po.id, name: `${po.po_number} · ${po.supplier}` }))}
          placeholder="Select a sent or received purchase order" value={poId} onChange={event => {
            setPoId(event.target.value);
            setInvoiceId('');
          }} />
      </Field>
      {purchase && <ActionForm key={`${purchase.id}:${invoiceId}`} className="space-y-3" onSubmit={(data, form) => void run(async () => {
        const lines = purchase.lines.map(line => ({
          po_line_id: line.id, quantity: Number(data.get(`qty-${line.id}`)), unit_cost: Number(data.get(`cost-${line.id}`)),
        })).filter(line => line.quantity > 0);
        checked(await createClient().rpc('save_supplier_invoice', {
          p_invoice: invoiceId || crypto.randomUUID(), p_po: poId, p_number: textField(data, 'invoice'), p_date: textField(data, 'date'),
          p_due: textField(data, 'due'), p_tax: Number(data.get('tax')), p_lines: lines, p_note: textField(data, 'note'),
        }));
        setInvoiceId('');
        form.reset();
      }, 'Invoice saved and matched against the purchase order.')}>
        <div className={formGrid}>
          <Field label="Invoice Number"><Input name="invoice" required maxLength={80} defaultValue={editInvoice?.invoice_number} /></Field>
          <Field label="Invoice Date"><Input name="date" type="date" required defaultValue={editInvoice?.invoice_date} /></Field>
          <Field label="Due Date"><Input name="due" type="date" required defaultValue={editInvoice?.due_date} /></Field>
          <Field label="Tax"><Input name="tax" type="number" required min="0" step="0.01" defaultValue={editInvoice?.tax ?? 0} /></Field>
          <Field label="Invoice Note"><Input name="note" maxLength={500} defaultValue={editInvoice?.note ?? ''} /></Field>
        </div>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead><tr className="border-b">{['SKU', 'Received', 'Billed Quantity', 'Billed Unit Price'].map(label => <th key={label} scope="col" className="p-2">{label}</th>)}</tr></thead>
          <tbody>{purchase.lines.map(line => <tr key={line.id}>
            <th scope="row" className="p-2">{line.sku}</th><td className="p-2">{line.quantity_received ?? 0}</td>
            <td className="min-w-24 p-2"><Input aria-label={`Billed quantity for ${line.sku}`} name={`qty-${line.id}`} type="number" min="0" defaultValue={billedLines.get(line.id)?.quantity ?? 0} /></td>
            <td className="min-w-28 p-2"><Input aria-label={`Billed price for ${line.sku}`} name={`cost-${line.id}`} type="number" min="0" step="0.0001" defaultValue={billedLines.get(line.id)?.unit_cost ?? line.unit_cost} /></td>
          </tr>)}</tbody>
        </table></div>
        <div className="flex flex-wrap gap-2">
          <Submit busy={busy}>Save and Check Invoice</Submit>
          {editInvoice && <Button type="button" variant="outline" disabled={busy} onClick={() => setInvoiceId('')}>Cancel Edit</Button>}
        </div>
      </ActionForm>}
      <h3 className="font-semibold">Recent Invoices</h3>
      {invoices.length ? <ul className="space-y-2">{invoices.map(invoice => <li key={invoice.id} className="space-y-2 rounded-md border p-3 text-sm">
        <span className="font-medium">{invoice.invoice_number} · {formatCurrency(Number(invoice.subtotal) + Number(invoice.tax), invoice.currency)}</span>
        <p className="capitalize text-muted-foreground">{invoice.status} · Due {invoice.due_date}</p>
        {invoice.note && <p>{invoice.note}</p>}
        {invoice.approval_reason && <p>Price exception approved · {invoice.approval_reason}</p>}
        {invoice.differences.map(difference => <p key={difference.po_line_id} className="text-destructive">
          {difference.sku} has {difference.received_available} unbilled units received. Invoice quantity {difference.quantity}, invoice unit price {difference.invoiced_price}, PO unit price {difference.po_price}.
        </p>)}
        {['pending', 'exception'].includes(invoice.status) && <ActionForm className="flex flex-wrap items-end gap-2" onSubmit={data => void run(async () => {
          const result = checked(await createClient().rpc('match_supplier_invoice', { p_invoice: invoice.id, p_action: 'approve', p_reason: textField(data, 'reason') || null }));
          if (result.status === 'approved') toast.success('Invoice approved.');
          else toast.error('Resolve the receiving or pricing differences before approval.');
        })}>
          {admin && invoice.status === 'exception' && <Field label="Reason for Price Exception"><Input name="reason" maxLength={500} /></Field>}
          <Submit busy={busy}>Approve Invoice</Submit>
          {purchases.some(order => order.id === invoice.po_id) && <Button type="button" variant="outline" disabled={busy} onClick={() => {
            setPoId(invoice.po_id);
            setInvoiceId(invoice.id);
          }}>Edit Invoice</Button>}
          <Button type="button" variant="outline" disabled={busy} onClick={() => {
            if (window.confirm(`Void invoice ${invoice.invoice_number}?`)) void run(async () => {
              checked(await createClient().rpc('match_supplier_invoice', { p_invoice: invoice.id, p_action: 'void' }));
            }, 'Invoice voided.');
          }}>Void</Button>
        </ActionForm>}
        {['approved', 'exported'].includes(invoice.status) && <Button type="button" variant="outline" disabled={busy}
          onClick={() => void run(async () => {
            const result = checked(await createClient().rpc('match_supplier_invoice', { p_invoice: invoice.id, p_action: 'export' })) as SupplierInvoice;
            exportToCSV(result.lines.map(line => ({
              Invoice: result.invoice_number, Supplier: result.supplier_id, 'PO ID': result.po_id, Date: result.invoice_date, Due: result.due_date,
              Currency: result.currency, 'PO Line ID': line.po_line_id, Quantity: line.quantity, 'Unit Cost': line.unit_cost,
              'Invoice Subtotal': result.subtotal, 'Invoice Tax': result.tax,
            })), 'supplier-invoice');
          })}>Export for Accounting</Button>}
      </li>)}</ul> : <Empty>No supplier invoices yet.</Empty>}
    </Panel>
  </div>;
}
