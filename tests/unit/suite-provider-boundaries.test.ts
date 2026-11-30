import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ShippingRate } from '@/lib/shipping';
import { recommendRate, type RoutingRule } from '@/lib/shipping-routing';
import { paidWooOrder, validWooCommerceSignature } from '@/lib/woocommerce';
import { carrierBolUrl, carrierQuote, ltlHandlingUnit } from '@/lib/freight-ltl';

describe('shipping rate recommendations', () => {
  const quote = (id: string, carrier: string, rate: string, delivery_days: number | null): ShippingRate =>
    ({ id, carrier, service: id, rate, delivery_days, currency: 'USD', est_delivery_date: null });
  const rule = (partial: Partial<RoutingRule>): RoutingRule => ({
    name: 'Standard', priority: 20, country: 'US', carrier: null, min_weight_oz: null, max_weight_oz: null,
    max_delivery_days: null, preference: 'lowest_cost', ...partial,
  });

  it('uses the first matching rule with an eligible rate', () => {
    const rates = [quote('ground', 'UPS', '7.00', 4), quote('express', 'FedEx', '14.50', 1), quote('no-estimate', 'USPS', '5.25', null)];
    const rules = [rule({}), rule({ name: 'Fast Parcels', priority: 5, max_delivery_days: 2, max_weight_oz: 16, preference: 'fastest' })];
    expect(recommendRate(rules, rates, 'us', 12)).toEqual({ rateId: 'express', rule: 'Fast Parcels' });
    expect(recommendRate(rules, rates, 'US', 20)).toEqual({ rateId: 'no-estimate', rule: 'Standard' });
    expect(recommendRate(rules, rates, 'CA', 12)).toBeNull();
  });
});

describe('WooCommerce order webhook', () => {
  it('checks the signed body and extracts the physical order details', () => {
    const order = {
      id: 10, currency: 'USD', billing: { email: 'buyer@example.test' },
      shipping: { first_name: 'Warehouse', last_name: 'Buyer', address_1: '101 Main Street', city: 'Portland' },
      line_items: [{ sku: 'CARTON1', quantity: 2, total: '10.00' }],
    };
    const body = JSON.stringify(order);
    const secret = 'test-woocommerce-secret';
    const signature = createHmac('sha256', secret).update(body).digest('base64');
    expect(validWooCommerceSignature(body, signature, secret)).toBe(true);
    expect(validWooCommerceSignature(body + ' ', signature, secret)).toBe(false);
    expect(validWooCommerceSignature(body, 'malformed', secret)).toBe(false);
    expect(paidWooOrder.parse(order)).toEqual({
      id: 10, currency: 'USD', email: 'buyer@example.test', name: 'Warehouse Buyer', address: '101 Main Street, Portland',
      lines: [{ sku: 'CARTON1', quantity: 2, total: '10.00' }],
    });
  });
});

describe('ShipStation freight offers and documents', () => {
  it('rates the weight and commodities for each pallet and validates the selected offer', () => {
    expect(ltlHandlingUnit({ description: 'Cartons', quantity: 2, weight: 310, length: 48, width: 40, height: 52,
      class: '85', units: 24, stackable: false })).toEqual({
      type: 'pallet', quantity: 2, length: 48, width: 40, height: 52, stackable: false, commodities: [
        { description: 'Cartons', quantity: 24, weight: 310, freight_class: '85' },
      ],
    });
    const offer = { offer_id: '0f2b41d8-6a17-4c9e-8f52-b71d3e9c4a68', freight_provider_account_id: 'se-4821',
      carrier_name: 'Freight Economy', service_name: 'LTL', total_charges: 842.37, transit_days: 3,
      quote_expiration_date: '2027-06-01T23:59:59Z' };
    expect(carrierQuote.parse(offer)).toEqual(offer);
    expect(carrierQuote.safeParse({ ...offer, offer_id: 'missing' }).success).toBe(false);
  });

  it('uses only ShipStation hosted document URLs', () => {
    const url = 'https://api.shipengine.com/v2/downloads/p1/fixture/bill_of_lading.pdf';
    expect(carrierBolUrl(url)?.href).toBe(url);
    expect(carrierBolUrl('https://example.test/v2/downloads/file.pdf')).toBeNull();
    expect(carrierBolUrl('https://api.shipengine.com@other.example.test/v2/downloads/file.pdf')).toBeNull();
    expect(carrierBolUrl('https://api.shipengine.com/v1/freight/provider_accounts')).toBeNull();
  });
});
