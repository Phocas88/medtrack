import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePortalCustomer } from '@/lib/portal-auth';
import { uuid } from '@/lib/security';
import { HttpError, routeError } from '@/lib/server-auth';

const sendReturn = z.object({ customer: uuid, order: uuid, product: uuid, id: uuid,
  quantity: z.number().int().positive().max(1000000), reason: z.string().trim().min(1).max(500) });

export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams;
    const { membership, session } = await requirePortalCustomer(uuid.parse(query.get('customer')));
    const order = query.get('reorder');
    const { data, error } = order
      ? await session.rpc('portal_reorder_lines', { p_customer: membership.customer_id, p_order: uuid.parse(order) })
      : await session.rpc('portal_commerce_account', { p_customer: membership.customer_id });
    if (error?.code === '42501') throw new HttpError(403, 'Commerce account unavailable');
    if (error?.code === 'P0001') throw new HttpError(409, error.message);
    if (error) throw error;
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return routeError(error); }
}

export async function POST(request: Request) {
  try {
    const input = sendReturn.parse(await request.json());
    const { membership, session } = await requirePortalCustomer(input.customer);
    const { data, error } = await session.rpc('request_portal_return', {
      p_request: input.id, p_customer: membership.customer_id, p_order: input.order, p_product: input.product,
      p_quantity: input.quantity, p_reason: input.reason,
    });
    if (error?.code === '42501') throw new HttpError(403, 'Commerce account unavailable');
    if (error?.code === 'P0001') throw new HttpError(409, error.message);
    if (error) throw error;
    return NextResponse.json({ id: data });
  } catch (error) { return routeError(error); }
}
