import { NextResponse } from 'next/server';
import { z } from 'zod';
import { uuid } from '@/lib/security';
import { HttpError, requireUser, routeError } from '@/lib/server-auth';
import { encryptToken } from '@/lib/shopify-crypto';
import { createServiceClient } from '@/lib/supabase/service';
import { wooApi, wooStoreUrl } from '@/lib/woocommerce-sync';

export async function POST(request: Request) {
  try {
    const user = await requireUser(['admin'], true);
    const input = z.object({
      connection: uuid, url: z.string().trim().url().max(500), key: z.string().trim().regex(/^ck_[a-zA-Z0-9]{20,100}$/),
      secret: z.string().trim().regex(/^cs_[a-zA-Z0-9]{20,100}$/), stock: z.boolean(), fulfillment: z.boolean(),
    }).parse(await request.json());
    const db = createServiceClient();
    const [access, store] = await Promise.all([
      db.rpc('suite_workspace_available', { p_tenant: user.tenant_id, p_product: 'commerce' }),
      db.from('woocommerce_connections').select('id').eq('tenant_id', user.tenant_id).eq('id', input.connection).eq('enabled', true).maybeSingle(),
    ]);
    if (access.error || store.error) throw access.error ?? store.error;
    if (!access.data || !store.data) throw new HttpError(403, 'An enabled WooCommerce store is required.');
    const credentials = { key: input.key, secret: input.secret };
    let url: string;
    try {
      url = wooStoreUrl(input.url).href;
      await wooApi(url, credentials, '/products?per_page=1');
    } catch { throw new HttpError(422, 'Verify the public store URL and the WooCommerce API key permissions.'); }
    const saved = await db.from('woocommerce_sync_accounts').upsert({
      connection_id: input.connection, tenant_id: user.tenant_id, base_url: url, encrypted_key: encryptToken(JSON.stringify(credentials)),
      publish_stock: input.stock, publish_fulfillment: input.fulfillment,
    });
    if (saved.error) throw saved.error;
    const queued = await db.rpc('queue_woo_store_sync', { p_tenant: user.tenant_id, p_connection: input.connection });
    if (queued.error) throw queued.error;
    return NextResponse.json({ success: true });
  } catch (error) { return routeError(error); }
}
