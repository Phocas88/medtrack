import type { SuiteProductId } from '@/lib/product-suite';

const setup = {
  purchasing: [
    ['approval', 'Define approval steps and minimum order values.'],
    ['supplier', 'Invite a supplier and have them open a sent purchase order.'],
    ['invoice', 'Receive a purchase order and approve a matching supplier invoice.'],
  ],
  analytics: [
    ['report', 'Save a report with your metrics, warehouse, and grouping.'],
    ['schedule', 'Set the schedule and lookback period.'],
    ['snapshot', 'Confirm the first scheduled CSV appears in your exports.'],
  ],
  commerce: [
    ['catalog', 'Name your storefront and choose which products buyers can order.'],
    ['terms', 'Set payment terms for a wholesale customer and invite them to the portal.'],
    ['store', 'Connect WooCommerce writeback if you sell on WooCommerce.'],
  ],
  pos: [
    ['register', 'Create a register at an active location and open a shift.'],
    ['cashier', 'Assign a cashier if staff will run the register.'],
    ['terminal', 'Connect a test reader to verify card payments if you accept cards.'],
  ],
  shipping: [
    ['load', 'Plan a freight load with its shipments or orders.'],
    ['carrier', 'Connect a carrier account for contracted LTL quotes.'],
    ['proof', 'Record the recipient and proof after dispatching a load.'],
  ],
  manufacturing: [
    ['revision', 'Release a bill of materials revision for a finished product.'],
    ['center', 'Set up a work center at a warehouse.'],
    ['run', 'Schedule a work order and post its first production run.'],
  ],
} satisfies Record<SuiteProductId, [string, string][]>;

export function SuiteSetupGuide({ product, progress, scheduler, email }: {
  product: SuiteProductId; progress: Record<string, boolean>; scheduler: boolean; email: boolean;
}) {
  const steps = setup[product];
  const done = steps.filter(([key]) => progress[key]).length;
  return <details className="rounded-lg border bg-card p-4" open={done===0}>
    <summary className="cursor-pointer font-semibold">Setup Guide <span className="ml-2 text-sm font-normal text-muted-foreground">{done} of {steps.length} recorded</span></summary>
    <ol className="ml-5 mt-3 list-decimal space-y-2 text-sm">
      {steps.map(([key, description]) => <li key={key}>{description} {progress[key] && <span className="font-medium text-primary">Recorded</span>}</li>)}
    </ol>
    {product === 'analytics' && (!scheduler || !email) && <p className="mt-3 text-sm text-muted-foreground">
      {!scheduler ? 'Scheduled reports need a configured automation worker.' : 'Scheduled CSV exports are available.'}
      {!email && ' Email delivery needs a verified sender.'}
    </p>}
  </details>;
}
