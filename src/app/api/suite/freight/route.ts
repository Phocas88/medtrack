import { NextResponse } from 'next/server';
import { HttpError, requireUser, routeError } from '@/lib/server-auth';
import { decryptToken, encryptToken } from '@/lib/shopify-crypto';
import { createServiceClient } from '@/lib/supabase/service';
import { carrierPickup, carrierQuote, ltlAction, ltlHandlingUnit, ltlParty, ltlRequest, LtlProviderError } from '@/lib/freight-ltl';

export async function POST(request: Request) {
  try {
    const user = await requireUser(undefined, true);
    const input = ltlAction.parse(await request.json());
    const db = createServiceClient();
    const access = await db.rpc('suite_workspace_available', { p_tenant: user.tenant_id, p_product: 'shipping' });
    if (access.error) throw access.error;
    if (!access.data) throw new HttpError(403, 'Shipping add-on required');
    if (input.action === 'connect') {
      if (user.role !== 'admin') throw new HttpError(403, 'Administrator required');
      if (input.key.startsWith('TEST_') !== input.test) {
        throw new HttpError(422, 'Use a ShipStation TEST_ API key in test mode and a production key in live mode.');
      }
      const accounts = await ltlRequest<{ freight_provider_accounts?: { freight_provider_account_id: string }[] }>(input.key, '/provider_accounts');
      if (!accounts.freight_provider_accounts?.some(account => account.freight_provider_account_id === input.accountId)) {
        throw new HttpError(422, 'The freight provider account is unavailable for this API key. Check the ShipStation connection.');
      }
      const result = await db.from('freight_ltl_carriers').upsert({
        tenant_id: user.tenant_id, name: input.name, provider_account_id: input.accountId,
        encrypted_credentials: encryptToken(input.key), test_mode: input.test,
      }, { onConflict: 'tenant_id,provider_account_id,test_mode' });
      if (result.error) throw result.error;
      return NextResponse.json({ success: true });
    }
    const quote = input.action === 'book' ? await db.from('freight_ltl_quotes').select('*')
      .eq('tenant_id', user.tenant_id).eq('id', input.quoteId).maybeSingle() : null;
    if (quote?.error) throw quote.error;
    if (input.action === 'book' && !quote?.data) throw new HttpError(404, 'Freight quote unavailable');
    const carrierId = input.action === 'quote' ? input.carrierId : quote!.data!.carrier_id;
    const carrier = await db.from('freight_ltl_carriers').select('*').eq('tenant_id', user.tenant_id).eq('id', carrierId).single();
    if (carrier.error || !carrier.data) throw new HttpError(404, 'Freight carrier unavailable');
    const key = decryptToken(carrier.data.encrypted_credentials);
    if (key.startsWith('TEST_') !== carrier.data.test_mode) throw new HttpError(409, 'Reconnect the freight provider with the correct API key.');
    if (input.action === 'quote') {
      const signature = await db.rpc('freight_load_signature', { p_tenant: user.tenant_id, p_load: input.loadId });
      if (signature.error) throw signature.error;
      if (!signature.data) throw new HttpError(409, 'Select a planned less-than-truckload shipment');
      const shipment = {
        ship_from: ltlParty(input.from), ship_to: ltlParty(input.to), handling_units: input.packages.map(ltlHandlingUnit),
      };
      const accountId: string = carrier.data.provider_account_id;
      const outcome = await ltlRequest<{ quotes?: unknown[] }>(key, '/quotes', {
        freight_provider_account_id: accountId, ...shipment, shipment_date: `${input.pickup}T00:00:00Z`,
        accessorials: { liftgate_pickup: input.liftgatePickup, liftgate_delivery: input.liftgateDelivery },
      });
      const offers = new Map<string, ReturnType<typeof carrierQuote.parse>>();
      for (const raw of outcome.quotes ?? []) {
        const parsed = carrierQuote.safeParse(raw);
        if (parsed.success && parsed.data.freight_provider_account_id === accountId && Date.parse(parsed.data.quote_expiration_date) > Date.now()) {
          offers.set(parsed.data.offer_id, parsed.data);
        }
      }
      if (!offers.size) throw new HttpError(422, 'No bookable quotes were returned for this lane and freight.');
      const saved = await db.from('freight_ltl_quotes').insert([...offers.values()].map(offer => ({
        tenant_id: user.tenant_id, load_id: input.loadId, carrier_id: carrierId, provider_quote_id: offer.offer_id,
        carrier_name: offer.carrier_name, service_name: offer.service_name, amount: offer.total_charges, currency: 'USD',
        delivery_days: offer.transit_days, expires_at: offer.quote_expiration_date, load_signature: signature.data,
        shipment: { from: input.from, to: input.to, pickup: input.pickup, packages: input.packages, booking: shipment, testMode: carrier.data.test_mode },
      }))).select('id,amount,currency,expires_at');
      if (saved.error) throw saved.error;
      return NextResponse.json({ quotes: saved.data });
    }

    const quoteData = quote!.data!;
    if (input.end <= input.start) throw new HttpError(400, 'Pickup window must end after it starts');
    if (quoteData.shipment.testMode !== carrier.data.test_mode) throw new HttpError(409, 'Get a new quote after changing the carrier mode');
    const claim = await db.rpc('claim_freight_pickup', { p_tenant: user.tenant_id, p_quote: input.quoteId, p_user: user.id });
    if (claim.error?.code === 'P0001') throw new HttpError(409, claim.error.message);
    if (claim.error) throw claim.error;
    if (claim.data.status !== 'claimed') return NextResponse.json(claim.data);
    let result: ReturnType<typeof carrierPickup.parse>;
    try {
      result = carrierPickup.parse(await ltlRequest(key, '/shipments', {
        ...quoteData.shipment.booking, offer_id: quoteData.provider_quote_id,
        pickup_details: { pickup_date: quoteData.shipment.pickup, ready_time: input.start, close_time: input.end,
          is_self_scheduled: false, location_type: quoteData.shipment.booking.ship_from.location_type },
        ...(input.notes ? { pickup_instructions: input.notes } : {}),
      }));
    } catch (error) {
      const rejected = error instanceof LtlProviderError && [400, 401, 403, 404, 422].includes(error.status);
      const status = rejected ? 'failed' : 'review';
      const message = rejected ? 'Carrier rejected the pickup. Check credentials and quote details.'
        : 'The carrier outcome is uncertain. Verify this pickup with the carrier before retrying.';
      const saved = await db.from('freight_ltl_bookings').update({ status, error: message }).eq('tenant_id', user.tenant_id).eq('claim_id', claim.data.claim);
      if (saved.error) throw saved.error;
      return NextResponse.json({ status, message });
    }
    const confirmation = result.confirmation_number || result.bol_number || result.freight_shipment_id;
    const saved = await db.from('freight_ltl_bookings').update({ status: 'booked', confirmation,
      provider_shipment_id: result.freight_shipment_id, pro_number: result.pro_number || null, error: null,
    }).eq('tenant_id', user.tenant_id).eq('claim_id', claim.data.claim);
    if (saved.error) throw saved.error;
    return NextResponse.json({ status: 'booked', confirmation, testMode: carrier.data.test_mode });
  } catch (error) {
    if (error instanceof LtlProviderError) return routeError(new HttpError(502, `Freight provider rejected the request with HTTP ${error.status}.`));
    return routeError(error);
  }
}
