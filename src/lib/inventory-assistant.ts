import 'server-only';
import { allRows } from '@/lib/all-rows';
export { allRows } from '@/lib/all-rows';
import { createClient } from '@/lib/supabase/server';
import { demoSessionExpiry } from '@/lib/demo-session';
import { HttpError } from '@/lib/server-auth';

export async function inventorySession({ allowDemo = false } = {}) {
  const db = await createClient();
  const { data: { user }, error: authError } = await db.auth.getUser();
  if (authError || !user) throw new HttpError(401, 'Sign in to your warehouse workspace.');
  if (!allowDemo && (user.is_anonymous || user.app_metadata?.invexiqs_demo_until !== undefined)) {
    throw new HttpError(403, 'Sign in with a warehouse manager or administrator account to use Warehouse AI.');
  }
  const demoExpiry = demoSessionExpiry(user);
  if (demoExpiry && Date.parse(demoExpiry) <= Date.now()) throw new HttpError(403, 'Your demo session has ended.');

  const { data: profile, error } = await db.from('users')
    .select('tenant_id, role, is_active, access_level').eq('id', user.id).maybeSingle();
  if (error) throw error;
  if (!profile?.tenant_id || !profile.is_active || profile.access_level === 'scanner_only' || !['admin', 'manager'].includes(profile.role)) {
    throw new HttpError(403, 'An active warehouse manager or administrator account is required.');
  }
  return { db, tenant: profile.tenant_id as string, userId: user.id, demo: Boolean(demoExpiry) };
}

export type InventorySession = Awaited<ReturnType<typeof inventorySession>>;

// PostgREST to-one embeds are objects at runtime, including on the untyped client.
export function relatedRow<T>(related: T | T[] | null | undefined): T | undefined {
  return Array.isArray(related) ? related[0] : related ?? undefined;
}

export async function inventoryAlerts({ db, tenant }: InventorySession, now: Date) {
  const today = now.toISOString().slice(0, 10);
  const [products, lots] = await Promise.all([
    allRows((from, to) => db.from('products')
      .select('id, sku, name, reorder_point, low_stock_threshold, expiry_alert_days')
      .eq('tenant_id', tenant).eq('is_archived', false).order('id').range(from, to)),
    allRows((from, to) => db.from('lots')
      .select('id, product_id, lot_number, expiration_date, quantity_on_hand')
      .eq('tenant_id', tenant).eq('status', 'active').gt('quantity_on_hand', 0)
      .order('id').range(from, to)),
  ]);
  const stock = new Map<string, number>();
  const productById = new Map(products.map(product => [product.id, product]));
  const expiring = [];
  for (const lot of lots) {
    stock.set(lot.product_id, (stock.get(lot.product_id) ?? 0) + lot.quantity_on_hand);
    const product = productById.get(lot.product_id);
    if (!product?.expiry_alert_days || !lot.expiration_date) continue;
    const cutoff = new Date(now.getTime() + product.expiry_alert_days * 86400000).toISOString().slice(0, 10);
    if (lot.expiration_date <= cutoff) expiring.push({
      id: lot.id, sku: product.sku, lot: lot.lot_number, expires: lot.expiration_date,
      expired: lot.expiration_date < today, onHand: lot.quantity_on_hand,
    });
  }
  const lowStock = products.flatMap(product => {
    const threshold = product.reorder_point ?? product.low_stock_threshold;
    const onHand = stock.get(product.id) ?? 0;
    return threshold > 0 && onHand < threshold
      ? [{ id: product.id, sku: product.sku, name: product.name, onHand, threshold }]
      : [];
  }).sort((a, b) => a.onHand - b.onHand);
  expiring.sort((a, b) => a.expires.localeCompare(b.expires));

  return {
    lowStock: { count: lowStock.length, records: lowStock.slice(0, 15) },
    expiring: { count: expiring.length, records: expiring.slice(0, 15) },
  };
}

export async function lookupInventory({ db, tenant }: InventorySession, sku: string) {
  const { data: product, error } = await db.from('products').select('id, sku, name')
    .eq('tenant_id', tenant).eq('is_archived', false)
    .ilike('sku', sku.replace(/[\\%_]/g, '\\$&')).maybeSingle();
  if (error) throw error;
  if (!product) return null;
  const [lots, bins] = await Promise.all([
    allRows((from, to) => db.from('lots').select('id, lot_number, location, quantity_on_hand, expiration_date')
      .eq('tenant_id', tenant).eq('product_id', product.id).eq('status', 'active')
      .gt('quantity_on_hand', 0).order('expiration_date', { nullsFirst: false }).order('id').range(from, to)),
    allRows((from, to) => db.from('bin_inventory').select('id, quantity, lot:lots(lot_number), bin:bins(bin_code, warehouse:locations(name))')
      .eq('tenant_id', tenant).eq('product_id', product.id).gt('quantity', 0)
      .order('quantity', { ascending: false }).order('id').range(from, to)),
  ]);
  return {
    ...product, activeLotOnHand: lots.reduce((sum, lot) => sum + lot.quantity_on_hand, 0),
    lotCount: lots.length, binRecordCount: bins.length, lots: lots.slice(0, 15),
    bins: bins.slice(0, 15).map(row => {
      const bin = relatedRow(row.bin);
      return { id: row.id, quantity: row.quantity, code: bin?.bin_code ?? null,
        warehouse: relatedRow(bin?.warehouse)?.name ?? null, lot: relatedRow(row.lot)?.lot_number ?? null };
    }),
  };
}
