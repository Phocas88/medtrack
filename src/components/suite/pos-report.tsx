'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { formatCurrency } from '@/lib/format';
import type { Metric, POSReceipt, POSReport } from '@/lib/suite-reports';
import { createClient } from '@/lib/supabase/client';
import { orderHref, ReportKpis, ReportLink, ReportStatus, ReportTable } from './report-ui';
import { Panel, selectClass } from './workspace-controls';

const metrics: Metric[] = [
  { id: 'net_sales', label: 'Sales Before Tax', format: 'money', description: 'Posted sales less tax, after point-of-sale discounts.' },
  { id: 'transactions', label: 'Transactions', description: 'Cash and card receipts posted in the period.' },
  { id: 'average_sale', label: 'Average Sale Before Tax', format: 'money', description: 'Sales before tax divided by posted transactions.' },
  { id: 'tax', label: 'Sales Tax Collected', format: 'money', description: 'Tax recorded on posted receipts.' },
  { id: 'refunds', label: 'Refunds Posted', format: 'money', description: 'Cash and settled card refunds created in the reporting period.' },
  { id: 'open_drawers', label: 'Open Cash Drawers', description: 'Register shifts that have not been closed.' },
  { id: 'drawer_cash', label: 'Expected Cash in Open Drawers', format: 'money', description: 'Opening floats and cash sales, adjusted for cash refunds and drawer entries.' },
  { id: 'cash_variance', label: 'Absolute Closeout Variance', format: 'money', description: 'Total overages and shortages by magnitude on shifts closed in the period.', issue: true },
  { id: 'payment_review', label: 'Card Payments Under Review', description: 'Pending, paid but unposted, or refund-pending card attempts.', issue: true },
];

type Line = { label: string; sku?: string; quantity: number; unitPrice: number; discount?: number };
function ReceiptDetail({ receipt, currency }: { receipt: POSReceipt; currency: string }) {
  const [detail, setDetail] = useState<{ items?: Line[]; failed?: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    void createClient().from('pos_sales').select('items').eq('id', receipt.id).abortSignal(controller.signal).single()
      .then(({ data, error }) => {
        if (!controller.signal.aborted) setDetail(error ? { failed: true } : { items: data?.items as Line[] });
      }, () => {
        if (!controller.signal.aborted) setDetail({ failed: true });
      });
    return () => controller.abort();
  }, [receipt.id]);
  const money = (amount: number) => formatCurrency(amount, currency);
  return <div className="space-y-3">
    {!detail && <p role="status" className="text-sm text-muted-foreground">Loading receipt details…</p>}
    {detail?.failed && <p role="alert" className="text-sm text-destructive">Could not load line items. Close and reopen this receipt to try again.</p>}
    {detail?.items && <ul className="max-h-64 divide-y overflow-auto rounded-md border px-3">
      {detail.items.map((line, index) => <li className="flex justify-between gap-3 py-2 text-sm" key={`${line.sku}-${index}`}>
        <span className="min-w-0"><strong className="block break-words">{line.label}</strong><span className="text-muted-foreground">{line.sku}</span></span>
        <span className="shrink-0">{line.quantity} × {money(line.unitPrice - (line.discount ?? 0))}</span>
      </li>)}
    </ul>}
    <dl className="grid grid-cols-2 gap-3 text-sm">
      <div><dt>Subtotal After Discounts</dt><dd className="font-semibold">{money(receipt.total - receipt.tax)}</dd></div>
      <div><dt>Tax</dt><dd className="font-semibold">{money(receipt.tax)}</dd></div>
      <div><dt>Amount Paid</dt><dd className="font-semibold">{money(receipt.total)}</dd></div>
      {receipt.payment_method === 'cash' && <>
        <div><dt>Cash Tendered</dt><dd className="font-semibold">{money(receipt.tendered)}</dd></div>
        <div><dt>Change Given</dt><dd className="font-semibold">{money(receipt.change)}</dd></div>
      </>}
    </dl>
    {receipt.order_number && <ReportLink href={orderHref(receipt.order_number)}>Open Warehouse Order</ReportLink>}
  </div>;
}

export function POSPerformance({ report, view, currency }: { report: POSReport; view: string; currency: string }) {
  const [method, setMethod] = useState('');
  const [register, setRegister] = useState('');
  const [receipt, setReceipt] = useState<POSReceipt>();
  const money = (amount: number) => formatCurrency(amount, currency);
  if (view === 'receipts') return <div className="space-y-4">
    <ReportKpis metrics={report.metrics} definitions={metrics.slice(0,5)} currency={currency} />
    <Panel title="Transaction History" description="Search the latest 150 posted receipts in this period. Open a transaction for line items, tax, and cash tender.">
      <div className="flex flex-wrap gap-3">
        <label className="grid min-w-36 gap-1.5 text-sm font-medium">Payment Method
          <select className={selectClass} value={method} onChange={event => setMethod(event.target.value)}>
            <option value="">All Payments</option><option value="cash">Cash</option><option value="card">Card</option>
          </select>
        </label>
        <label className="grid min-w-36 gap-1.5 text-sm font-medium">Register
          <select className={selectClass} value={register} onChange={event => setRegister(event.target.value)}>
            <option value="">All Registers</option>
            {[...new Set(report.receipts.map(row => row.register_name))].sort().map(name => <option value={name} key={name}>{name}</option>)}
          </select>
        </label>
      </div>
      <ReportTable rows={report.receipts.filter(row => (!method || row.payment_method === method) && (!register || row.register_name === register))}
        columns={[
          { key: 'order_number', label: 'Receipt / Order', className: 'min-w-36 break-all', render: row => <button type="button"
            className="text-left font-medium text-primary underline" onClick={() => setReceipt(row)}>{row.order_number ?? row.id.slice(0,8)}</button> },
          { key: 'register_name', label: 'Register', sortable: true, className: 'min-w-36' },
          { key: 'payment_method', label: 'Payment', render: row => <ReportStatus>{row.payment_method}</ReportStatus> },
          { key: 'created_at', label: 'Posted', sortable: true, render: row => new Date(row.created_at).toLocaleString() },
          { key: 'total', label: 'Amount Paid', sortable: true, render: row => money(row.total) },
          { key: 'tax', label: 'Tax', sortable: true, render: row => money(row.tax) },
        ]}
        name="pos_transactions" searchKeys={['order_number','register_name']}
        searchPlaceholder="Search receipt or register" emptyMessage="No transactions match these filters." />
    </Panel>
    <Dialog open={!!receipt} onOpenChange={open => { if (!open) setReceipt(undefined); }}>
      {receipt && <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Transaction Receipt</DialogTitle>
          <DialogDescription className="break-words">{receipt.order_number} · {receipt.register_name} · {new Date(receipt.created_at).toLocaleString()}</DialogDescription>
        </DialogHeader>
        <ReceiptDetail key={receipt.id} receipt={receipt} currency={currency} />
      </DialogContent>}
    </Dialog>
  </div>;

  return <div className="space-y-4">
    <ReportKpis metrics={report.metrics} definitions={metrics} currency={currency} />
    <Panel title="Cash Drawer Position" description="Expected cash updates as register sales post. Compare it with counted cash on shift closeout.">
      <ReportTable rows={report.drawers} name="open_cash_drawers" emptyMessage="No open cash drawers." columns={[
        { key: 'register_name', label: 'Register', className: 'min-w-36' },
        { key: 'opened_at', label: 'Opened', sortable: true, render: row => new Date(row.opened_at).toLocaleString() },
        { key: 'opening_cash', label: 'Opening Float', sortable: true, render: row => money(row.opening_cash) },
        { key: 'expected', label: 'Expected Cash', sortable: true, render: row => money(row.expected) },
        { key: 'transactions', label: 'Shift Sales', sortable: true },
        { key: 'actions', label: 'Checkout', render: row => <Button asChild size="sm"><a href={`/pos?register=${row.register_id}`}>Open Checkout</a></Button> },
      ]} />
    </Panel>
    <Panel title="Sales by Register" description="Compare register totals. Cash and card amounts include tax.">
      <ReportTable rows={report.registers.map(row => ({ ...row, id: row.register_id ?? 'unassigned' }))}
        name="sales_by_register" emptyMessage="No register sales in this period." columns={[
          { key: 'register_name', label: 'Register', className: 'min-w-36' },
          { key: 'warehouse', label: 'Location', sortable: true },
          { key: 'transactions', label: 'Transactions', sortable: true },
          { key: 'net_sales', label: 'Before Tax', sortable: true, render: row => money(row.net_sales) },
          { key: 'cash', label: 'Cash Collected', sortable: true, render: row => money(row.cash) },
          { key: 'card', label: 'Card Collected', sortable: true, render: row => money(row.card) },
        ]} />
    </Panel>
    <Panel title="Top Counter-Sale Products">
      <ReportTable rows={report.products.map(row => ({ ...row, id: row.sku }))} name="counter_sale_product_mix" emptyMessage="No counter-sale products in this period." columns={[
        { key: 'sku', label: 'SKU' }, { key: 'name', label: 'Product' }, { key: 'units', label: 'Units Sold', sortable: true },
      ]} />
    </Panel>
  </div>;
}
