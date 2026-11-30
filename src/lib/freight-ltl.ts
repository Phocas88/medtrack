import { z } from 'zod';
import { uuid } from '@/lib/security';

const realDate = z.string().date();
export const shipStationId = z.string().regex(/^se-[0-9]{1,24}$/);
export const freightClasses = ['50', '55', '60', '65', '70', '77.5', '85', '92.5', '100', '110', '125', '150', '175', '200', '250', '300', '400', '500'] as const;
const contact = z.object({
  person: z.string().trim().min(1).max(100), phone: z.string().trim().min(7).max(32),
  email: z.string().trim().email().max(120), company: z.string().trim().min(1).max(100),
  street: z.string().trim().min(1).max(150), city: z.string().trim().min(1).max(85),
  region: z.string().trim().min(1).max(30), postal: z.string().trim().min(1).max(15), country: z.enum(['US', 'CA']),
  locationType: z.enum(['commercial', 'residential', 'limited_access']),
});
const packageInput = z.object({
  description: z.string().trim().min(1).max(120), quantity: z.number().int().min(1).max(100),
  weight: z.number().positive().max(20000), length: z.number().positive().max(1000),
  width: z.number().positive().max(500), height: z.number().positive().max(500),
  class: z.enum(freightClasses), nmfc: z.string().trim().max(30).optional(),
  units: z.number().int().positive().max(20000), stackable: z.boolean(),
});
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const ltlAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('connect'), name: z.string().trim().min(1).max(80), accountId: shipStationId,
    key: z.string().trim().min(12).max(300).regex(/^[a-zA-Z0-9_-]+$/), test: z.boolean() }),
  z.object({ action: z.literal('quote'), loadId: uuid, carrierId: uuid, pickup: realDate,
    from: contact, to: contact, packages: z.array(packageInput).min(1).max(30),
    liftgatePickup: z.boolean(), liftgateDelivery: z.boolean() }),
  z.object({ action: z.literal('book'), quoteId: uuid, start: time, end: time, notes: z.string().trim().max(300) }),
]);

export const carrierQuote = z.object({
  offer_id: uuid, freight_provider_account_id: shipStationId, carrier_name: z.string().min(1).max(140),
  service_name: z.string().max(140).nullable().optional(), total_charges: z.number().finite().min(0).max(99999999999),
  transit_days: z.number().int().nonnegative().max(365).nullable().optional(), quote_expiration_date: z.string().datetime({ offset: true }),
});
export const carrierPickup = z.object({
  freight_shipment_id: shipStationId, bol_number: z.string().max(140).nullable().optional(),
  confirmation_number: z.string().max(140).nullable().optional(), pro_number: z.string().max(140).nullable().optional(),
});

export class LtlProviderError extends Error {
  constructor(public status: number) { super(`Freight carrier returned HTTP ${status}`); }
}

export async function ltlRequest<T>(key: string, path: string, payload?: object): Promise<T> {
  const response = await fetch(`https://api.shipengine.com/v1/freight${path}`, {
    method: payload ? 'POST' : 'GET', headers: { 'API-Key': key, 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(18000),
  });
  if (!response.ok) throw new LtlProviderError(response.status);
  const length = Number(response.headers.get('content-length') ?? 0);
  if (length > 4000000) throw new Error('Freight provider response exceeds the size limit');
  const raw = await response.text();
  if (Buffer.byteLength(raw) > 4000000) throw new Error('Freight provider response exceeds the size limit');
  return JSON.parse(raw) as T;
}

export function ltlParty(party: z.infer<typeof contact>) {
  return { name: party.person, phone: party.phone, email: party.email, company_name: party.company,
    address_line1: party.street, city_locality: party.city, state_province: party.region,
    postal_code: party.postal, country_code: party.country, location_type: party.locationType };
}

export function ltlHandlingUnit(item: z.infer<typeof packageInput>) {
  return { type: 'pallet', quantity: item.quantity, length: item.length, width: item.width, height: item.height,
    stackable: item.stackable, commodities: [{ description: item.description, quantity: item.units, weight: item.weight,
      freight_class: item.class, ...(item.nmfc ? { nmfc_code: item.nmfc } : {}) }] };
}

export function carrierBolUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && ['api.shipengine.com', 'api.shipstation.com'].includes(url.hostname)
      && !url.port && !url.username && !url.password && /^\/v[12]\/downloads\//.test(url.pathname)) return url;
  } catch { return null; }
  return null;
}
