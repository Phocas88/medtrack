import { NextResponse } from 'next/server';
import Stripe from 'stripe';
import { z } from 'zod';
import { uuid } from '@/lib/security';
import { HttpError, requireUser, routeError } from '@/lib/server-auth';
import { decryptToken } from '@/lib/shopify-crypto';
import { createServiceClient } from '@/lib/supabase/service';

export async function POST(request: Request) {
  try {
    const user = await requireUser(undefined, true, true);
    const { id } = z.object({ id: uuid }).parse(await request.json());
    const db = createServiceClient();
    const entry = await db.from('pos_sale_returns').select('*').eq('tenant_id', user.tenant_id).eq('id', id).maybeSingle();
    if (entry.error) throw entry.error;
    if (!entry.data || entry.data.payment_method !== 'card') throw new HttpError(404, 'Card return unavailable');
    if (entry.data.status === 'refunded') return NextResponse.json({ status: 'refunded' });
    const sale = await db.from('pos_sales').select('request_id').eq('tenant_id', user.tenant_id).eq('id', entry.data.sale_id).single();
    if (sale.error) throw sale.error;
    const payment = await db.from('pos_card_attempts').select('id,intent_id,register_id,quote,currency')
      .eq('tenant_id', user.tenant_id).eq('id', sale.data.request_id).eq('status', 'posted').single();
    if (payment.error) throw payment.error;
    const terminal = await db.from('pos_terminal_credentials').select('encrypted_key,livemode')
      .eq('tenant_id', user.tenant_id).eq('register_id', payment.data.register_id).maybeSingle();
    if (terminal.error) throw terminal.error;
    if (!terminal.data || !payment.data.intent_id) throw new HttpError(409, 'Reconnect the original Stripe account to process this refund.');
    const stripe = new Stripe(decryptToken(terminal.data.encrypted_key));
    const intent = await stripe.paymentIntents.retrieve(payment.data.intent_id);
    const cents = Math.round(Number(entry.data.amount)*100);
    if (intent.status !== 'succeeded' || intent.amount_received < cents || intent.currency !== payment.data.currency
      || intent.livemode !== terminal.data.livemode || intent.metadata.invexiqsCheckout !== payment.data.id
      || intent.metadata.invexiqsTenant !== user.tenant_id) throw new HttpError(409, 'The original Stripe charge could not be verified.');
    let refund: Stripe.Refund | undefined = entry.data.provider_refund_id ? await stripe.refunds.retrieve(entry.data.provider_refund_id) : undefined;
    if (!refund) {
      for await (const prior of stripe.refunds.list({ payment_intent: intent.id, limit: 100 })) {
        if (prior.metadata?.invexiqsReturn === id) { refund = prior; break; }
      }
    }
    refund ??= await stripe.refunds.create({ payment_intent: intent.id, amount: cents, metadata: { invexiqsReturn: id } },
      { idempotencyKey: `invexiqs-pos-sale-return-${id}` });
    if (refund.amount !== cents || refund.metadata?.invexiqsReturn !== id) throw new HttpError(409, 'Stripe refund requires reconciliation.');
    const result = await db.rpc('finish_pos_sale_refund', { p_tenant: user.tenant_id, p_id: id,
      p_refund: refund.id, p_paid: refund.status === 'succeeded' });
    if (result.error) throw result.error;
    return NextResponse.json({ status: refund.status === 'succeeded' ? 'refunded' : 'refund_due' });
  } catch (error) {
    if (error instanceof Stripe.errors.StripeError) return routeError(new HttpError(502, 'Stripe refund needs review. Check the original payment in Stripe.'));
    return routeError(error);
  }
}
