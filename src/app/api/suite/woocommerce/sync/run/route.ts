import { NextResponse } from 'next/server';
import { z } from 'zod';
import { uuid } from '@/lib/security';
import { HttpError, requireUser, routeError } from '@/lib/server-auth';
import { createServiceClient } from '@/lib/supabase/service';
import { drainWooCommerceJobs } from '@/lib/woocommerce-sync';

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const user = await requireUser(['admin'], true);
    const { connection } = z.object({ connection: uuid }).parse(await request.json());
    const db = createServiceClient();
    const { data, error } = await db.rpc('suite_workspace_available', { p_tenant: user.tenant_id, p_product: 'commerce' });
    if (error) throw error;
    if (!data) throw new HttpError(403, 'Commerce access is required.');
    return NextResponse.json(await drainWooCommerceJobs(5, { tenant: user.tenant_id, connection }));
  } catch (error) { return routeError(error); }
}
