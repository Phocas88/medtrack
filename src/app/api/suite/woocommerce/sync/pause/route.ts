import { NextResponse } from 'next/server';
import { z } from 'zod';
import { uuid } from '@/lib/security';
import { HttpError, requireUser, routeError } from '@/lib/server-auth';
import { createServiceClient } from '@/lib/supabase/service';

export async function POST(request: Request) {
  try {
    const user = await requireUser(['admin'], true);
    const { connection } = z.object({ connection: uuid }).parse(await request.json());
    const db = createServiceClient();
    const result = await db.from('woocommerce_sync_accounts').update({ publish_stock: false, publish_fulfillment: false })
      .eq('tenant_id', user.tenant_id).eq('connection_id', connection).select('connection_id').maybeSingle();
    if (result.error) throw result.error;
    if (!result.data) throw new HttpError(404, 'WooCommerce sync account unavailable');
    return NextResponse.json({ success: true });
  } catch (error) { return routeError(error); }
}
