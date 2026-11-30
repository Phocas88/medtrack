'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { formatCurrency } from '@/lib/format';
import { exportToCSV } from '@/lib/csv';
import { createClient } from '@/lib/supabase/client';
import { ActionForm, checked, Empty, Field, formGrid, type Option, Panel, postJson, SelectOption, Submit, textField, useWorkspaceAction } from './workspace-controls';

export type WholesaleInvoice = {
  id: string; invoice_number: number; order_id: string; customer_id: string; issued_on: string; due_on: string;
  currency: string; subtotal: number; tax: number; paid: number; credit: number; balance: number; customer_credit: number;
  lines: { sku: string; name: string; quantity: number; unit_price: number }[];
};
export type WholesaleReturn = { id: string; order_id: string; customer_id: string; product_id: string; quantity: number; reason: string; status: string; credit: number };
type ReturnLot = { id: string; lot_number: string; available: number };

export function CommerceAccountWorkspace({ customers, orders, terms, invoices, returns, products, admin }: {
  customers: Option[]; orders: Option[]; terms: { customer_id: string; net_days: number }[];
  invoices: WholesaleInvoice[]; returns: WholesaleReturn[]; products: Option[]; admin: boolean;
}) {
  const { busy, run } = useWorkspaceAction();
  const [inspection, setInspection] = useState<{ id: string; lots: ReturnLot[] }>();
  const customerNames = new Map(customers.map(item => [item.id, item.name]));
  const productNames = new Map(products.map(item => [item.id, item.name]));
  return <div className="space-y-4">
    <Panel title="Wholesale Billing" description="Assign payment terms and invoice shipped portal orders. Record payments and credits against the invoice balance.">
      {admin && <ActionForm className={formGrid} onSubmit={data => void run(async () => {
        const days = textField(data, 'days');
        checked(await createClient().rpc('save_commerce_terms', { p_customer: textField(data, 'customer'), p_days: days ? Number(days) : null }));
      }, 'Customer payment terms saved.')}>
        <Field label="Customer"><SelectOption name="customer" options={customers} placeholder="Select customer" required /></Field>
        <Field label="Net Payment Days"><Input name="days" type="number" min="0" max="120" placeholder="Blank removes terms" /></Field>
        <div className="self-end"><Submit busy={busy}>Save Terms</Submit></div>
      </ActionForm>}
      {!!terms.length && <ul className="space-y-1 text-sm">{terms.map(term => <li key={term.customer_id}>{customerNames.get(term.customer_id)} · Net {term.net_days}</li>)}</ul>}
      <ActionForm className="flex flex-wrap items-end gap-2" onSubmit={data => void run(async () => {
        checked(await createClient().rpc('issue_commerce_invoice', { p_order: textField(data, 'order') }));
      }, 'Invoice is available in the customer portal.')}>
        <Field label="Fulfilled Wholesale Order"><SelectOption name="order" options={orders} placeholder="Select shipped order" required /></Field>
        <Submit busy={busy}>Issue Invoice</Submit>
      </ActionForm>
      {invoices.length ? <ul className="space-y-2">{invoices.map(invoice => <li key={invoice.id} className="space-y-2 rounded border p-3 text-sm">
        <h3 className="font-semibold">INV-{invoice.invoice_number} · {customerNames.get(invoice.customer_id)}</h3>
        <p>Due {invoice.due_on} · Balance {formatCurrency(invoice.balance, invoice.currency)} · Paid {formatCurrency(invoice.paid, invoice.currency)}</p>
        {Number(invoice.credit)>0 && <p>Return credit {formatCurrency(invoice.credit, invoice.currency)} · Remaining customer credit {formatCurrency(invoice.customer_credit, invoice.currency)}</p>}
        {Number(invoice.balance)>0 && <ActionForm className="flex flex-wrap items-end gap-2" onSubmit={(data, form) => void run(async () => {
          checked(await createClient().rpc('record_commerce_invoice_payment', { p_id: crypto.randomUUID(), p_invoice: invoice.id,
            p_amount: Number(data.get('amount')), p_reference: textField(data, 'reference') }));
          form.reset();
        }, 'Payment recorded.')}>
          <Field label="Payment Amount"><Input name="amount" type="number" min="0.01" max={invoice.balance} step="0.01" required /></Field>
          <Field label="Payment Reference"><Input name="reference" maxLength={120} required /></Field>
          <Submit busy={busy}>Record Payment</Submit>
        </ActionForm>}
        <Button type="button" variant="outline" onClick={() => exportToCSV(invoice.lines.map(line => ({
          Invoice: `INV-${invoice.invoice_number}`, Date: invoice.issued_on, Due: invoice.due_on, Currency: invoice.currency,
          SKU: line.sku, Product: line.name, Quantity: line.quantity, 'Unit Price': line.unit_price, Tax: invoice.tax, Balance: invoice.balance,
        })), `invoice-${invoice.invoice_number}`)}>Export Invoice</Button>
      </li>)}</ul> : <Empty>No wholesale invoices yet.</Empty>}
    </Panel>
    <Panel title="Customer Returns" description="Review buyer requests, inspect returned lots, and post any invoice credit.">
      {returns.length ? <ul className="space-y-2">{returns.map(item => <li key={item.id} className="space-y-2 rounded border p-3 text-sm">
        <h3 className="font-semibold">{customerNames.get(item.customer_id)} · {item.quantity} × {productNames.get(item.product_id)}</h3>
        <p className="capitalize">{item.status}</p><p className="break-words text-muted-foreground">{item.reason}</p>
        {item.status === 'requested' && <div className="flex flex-wrap gap-2">{['accept','decline'].map(action => <Button key={action}
          type="button" variant={action === 'accept' ? 'default' : 'outline'} disabled={busy}
          onClick={() => void run(async () => { checked(await createClient().rpc('review_portal_return', { p_request: item.id, p_action: action })); })}>
          {action === 'accept' ? 'Accept Return' : 'Decline Request'}
        </Button>)}</div>}
        {item.status === 'accepted' && <Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => {
          const lots = checked(await createClient().rpc('commerce_return_lots', { p_request: item.id }));
          setInspection({ id: item.id, lots: lots ?? [] });
        })}>Inspect Returned Lots</Button>}
        {inspection?.id === item.id && inspection.lots.length>0 && <ActionForm className="space-y-2" onSubmit={data => void run(async () => {
          const lots = inspection.lots.map(lot => ({ lot_id: lot.id, quantity: Number(data.get(lot.id)) })).filter(lot => lot.quantity>0);
          checked(await createClient().rpc('review_portal_return', { p_request: item.id, p_action: 'receive', p_lots: lots,
            p_disposition: textField(data, 'disposition') }));
          setInspection(undefined);
        }, 'Return received and inventory reviewed.')}>
          <div className={formGrid}>{inspection.lots.map(lot => <Field key={lot.id} label={lot.lot_number}>
            <Input name={lot.id} type="number" min="0" max={lot.available} defaultValue="0" />
          </Field>)}</div>
          <Field label="Inspection Disposition"><SelectOption name="disposition" placeholder="Choose disposition" required options={[
            { id: 'restock', name: 'Restock' }, { id: 'quarantine', name: 'Quarantine' }, { id: 'destroy', name: 'Discard' },
          ]} /></Field>
          <Submit busy={busy}>Post Return</Submit>
        </ActionForm>}
        {inspection?.id === item.id && !inspection.lots.length && <Empty>No eligible shipment lots remain.</Empty>}
      </li>)}</ul> : <Empty>No buyer returns yet.</Empty>}
    </Panel>
  </div>;
}

export function WooWriteback({ connections, accounts, products, mappings, jobs, admin }: {
  connections: Option[]; accounts: { connection_id: string; base_url: string; publish_stock: boolean; publish_fulfillment: boolean }[];
  products: Option[]; mappings: { connection_id: string; product_id: string; remote_product: number; remote_variation: number }[];
  jobs: { connection_id: string; kind: string; resource_id: string; state: string; failure: string | null }[]; admin: boolean;
}) {
  const { busy, run } = useWorkspaceAction();
  const names = new Map(connections.map(item => [item.id, item.name]));
  const productNames = new Map(products.map(item => [item.id, item.name]));
  return <Panel title="WooCommerce Stock and Fulfillment Sync" description="Publish available inventory for mapped SKUs and send shipment tracking back to imported orders.">
    {admin && <ActionForm className={formGrid} onSubmit={(data, form) => void run(async () => {
      await postJson('/api/suite/woocommerce/sync', { connection: textField(data, 'connection'), url: textField(data, 'url'),
        key: textField(data, 'key'), secret: textField(data, 'secret'), stock: data.has('stock'), fulfillment: data.has('fulfillment') });
      form.reset();
    }, 'WooCommerce writeback settings saved.')}>
      <Field label="Store"><SelectOption name="connection" options={connections} placeholder="Select connected store" required /></Field>
      <Field label="Store URL"><Input type="url" name="url" placeholder="https://shop.example.com" required /></Field>
      <Field label="API Consumer Key"><Input type="password" name="key" autoComplete="new-password" required /></Field>
      <Field label="API Consumer Secret"><Input type="password" name="secret" autoComplete="new-password" required /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="stock" /> Publish Invexiqs stock quantities</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="fulfillment" /> Publish shipment tracking and completed orders</label>
      <Submit busy={busy}>Save Writeback Settings</Submit>
    </ActionForm>}
    <ul className="space-y-2 text-sm">{accounts.map(account => <li key={account.connection_id} className="flex flex-wrap items-center gap-2">
      <span>{names.get(account.connection_id) ?? 'Store'} · {account.base_url} · {account.publish_stock ? 'Stock enabled' : 'Stock paused'} · {account.publish_fulfillment ? 'Fulfillment enabled' : 'Fulfillment paused'}</span>
      {admin && names.has(account.connection_id) && (account.publish_stock || account.publish_fulfillment) && <>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run(async () => {
          const result = await postJson<{ processed: number; failed: number }>('/api/suite/woocommerce/sync/run', { connection: account.connection_id });
          if (result.failed) toast.error(`${result.failed} of ${result.processed} sync jobs failed. Check Recent Sync Activity.`);
          else toast.success(result.processed ? `Processed ${result.processed} sync jobs.` : 'No sync jobs are ready.');
        })}>Sync Now</Button>
        <Button type="button" variant="outline" size="sm" disabled={busy}
          onClick={() => void run(() => postJson('/api/suite/woocommerce/sync/pause', { connection: account.connection_id }), 'Writeback paused.')}>Pause Sync</Button>
      </>}
    </li>)}</ul>
    {admin && !!accounts.length && <ActionForm className={formGrid} onSubmit={(data, form) => void run(async () => {
      checked(await createClient().rpc('save_woo_stock_mapping', { p_connection: textField(data, 'connection'), p_product: textField(data, 'product'),
        p_remote: Number(data.get('remote')), p_variation: Number(data.get('variation') || 0) }));
      form.reset();
    }, 'Stock mapping queued.')}>
      <Field label="Sync Account"><SelectOption name="connection" options={accounts.filter(a => names.has(a.connection_id)).map(a => ({ id: a.connection_id, name: names.get(a.connection_id)! }))} placeholder="Select account" required /></Field>
      <Field label="Invexiqs SKU"><SelectOption name="product" options={products} placeholder="Select product" required /></Field>
      <Field label="WooCommerce Product ID"><Input name="remote" type="number" min="1" max={Number.MAX_SAFE_INTEGER} required /></Field>
      <Field label="WooCommerce Variation ID"><Input name="variation" type="number" min="0" max={Number.MAX_SAFE_INTEGER} placeholder="Optional" /></Field>
      <Submit busy={busy}>Save Product Mapping</Submit>
    </ActionForm>}
    {!!mappings.length && <ul className="divide-y text-sm">{mappings.map(mapping => <li key={`${mapping.connection_id}-${mapping.product_id}`} className="flex flex-wrap items-center gap-2 py-2">
      <span>{productNames.get(mapping.product_id)} · {names.get(mapping.connection_id)} #{mapping.remote_product}{mapping.remote_variation ? ` / ${mapping.remote_variation}` : ''}</span>
      {admin && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => {
        if (window.confirm('Remove this stock mapping?')) void run(async () => {
          checked(await createClient().rpc('save_woo_stock_mapping', { p_connection: mapping.connection_id, p_product: mapping.product_id, p_remote: null }));
        }, 'Stock mapping removed.');
      }}>Remove Mapping</Button>}
    </li>)}</ul>}
    <h3 className="font-semibold">Recent Sync Activity</h3>
    {jobs.length ? <ul className="divide-y text-sm">{jobs.map(job => <li key={`${job.connection_id}-${job.kind}-${job.resource_id}`} className="py-2">
      <p className="capitalize">{names.get(job.connection_id)} · {job.kind} · {job.state}</p>
      {job.failure && <p className="text-muted-foreground">{job.failure}</p>}
      {job.state === 'failed' && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
        checked(await createClient().rpc('retry_woo_writeback', { p_connection: job.connection_id, p_kind: job.kind, p_resource: job.resource_id }));
      }, 'Sync queued for retry.')}>Retry Sync</Button>}
    </li>)}</ul> : <Empty>No WooCommerce writeback jobs yet.</Empty>}
  </Panel>;
}
