import Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as createCheckout } from '@/app/api/stripe/add-on/route';
import { POST as stripeWebhook } from '@/app/api/stripe/webhook/route';

const fixtures = vi.hoisted(() => ({
  tenant: '10000000-0000-4000-8000-000000000001',
  checkout: '10000000-0000-4000-8000-000000000002',
  customer: 'cus_testFixture', subscription: 'sub_testFixture', signingSecret: 'whsec_fixture_only',
  lookup: vi.fn(), rpc: vi.fn(), createSession: vi.fn(), retrieveSubscription: vi.fn(),
}));

vi.mock('@/lib/server-auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/server-auth')>(),
  requireUser: vi.fn(async () => ({ tenant_id: fixtures.tenant })),
}));
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({ rpc: fixtures.rpc, from: () => ({ select: () => ({ eq: () => ({
    single: fixtures.lookup, maybeSingle: fixtures.lookup,
  }) }) }) }),
}));
vi.mock('@/lib/billing', async importOriginal => {
  const { default: StripeSDK } = await import('stripe');
  const client = new StripeSDK('sk_test_fixture_only');
  return {
    ...await importOriginal<typeof import('@/lib/billing')>(),
    stripeClient: () => ({ webhooks: client.webhooks, subscriptions: { retrieve: fixtures.retrieveSubscription },
      checkout: { sessions: { create: fixtures.createSession } } }),
  };
});

const products = ['purchasing', 'analytics', 'commerce', 'pos', 'shipping', 'manufacturing'] as const;
const testPrice = (product: string) => `price_Test${product}01`;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', fixtures.signingSecret);
  fixtures.lookup.mockResolvedValue({ data: { tenant_id: fixtures.tenant, stripe_customer_id: fixtures.customer } });
});
afterEach(() => vi.unstubAllEnvs());

describe('add-on billing with test pricing', () => {
  it.each(products)('uses the server-selected recurring price and stable checkout key for %s', async product => {
    const price = testPrice(product);
    vi.stubEnv(`STRIPE_PRICE_ADDON_${product.toUpperCase()}`, price);
    fixtures.rpc.mockResolvedValue({ data: { id: fixtures.checkout, price, expires_at: '2027-01-02T00:00:00Z' } });
    fixtures.createSession.mockResolvedValue({ url: 'https://checkout.stripe.com/test-fixture' });
    const checkout = () => createCheckout(new Request('http://localhost/api/stripe/add-on', {
      method: 'POST', body: JSON.stringify({ product, price: 'price_ClientChoice' }),
    }));
    expect(await (await checkout()).json()).toEqual({ url: 'https://checkout.stripe.com/test-fixture' });
    expect((await checkout()).status).toBe(200);
    expect(fixtures.rpc).toHaveBeenCalledWith('reserve_suite_checkout', { p_tenant: fixtures.tenant, p_product: product, p_price: price });
    expect(fixtures.createSession.mock.calls[1]).toEqual(fixtures.createSession.mock.calls[0]);
    expect(fixtures.createSession).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'subscription', customer: fixtures.customer, line_items: [{ price, quantity: 1 }],
      subscription_data: { metadata: { tenantId: fixtures.tenant, suiteProduct: product, suiteCheckout: fixtures.checkout } },
    }), { idempotencyKey: `suite-checkout-${fixtures.checkout}` });
  });

  it('verifies the signature and forwards current provider state without changing WMS billing', async () => {
    const stripe = new Stripe('sk_test_fixture_only');
    const now = Math.floor(Date.now() / 1000);
    const event = JSON.stringify({
      id: 'evt_testFixture', created: now, type: 'invoice.paid',
      data: { object: { parent: { subscription_details: { subscription: fixtures.subscription } } } },
    });
    const signature = stripe.webhooks.generateTestHeaderString({ payload: event, secret: fixtures.signingSecret });
    const request = (body: string) => new Request('http://localhost/api/stripe/webhook', {
      method: 'POST', headers: { 'stripe-signature': signature }, body,
    });
    expect((await stripeWebhook(request(event + ' '))).status).toBe(400);
    expect(fixtures.retrieveSubscription).not.toHaveBeenCalled();
    const price = testPrice('analytics');
    fixtures.retrieveSubscription.mockResolvedValue({
      id: fixtures.subscription, customer: fixtures.customer, status: 'past_due',
      metadata: { tenantId: fixtures.tenant, suiteProduct: 'analytics', suiteCheckout: fixtures.checkout },
      items: { has_more: false, data: [{ price: { id: price }, quantity: 1, current_period_end: now + 86400 }] },
    });
    fixtures.rpc.mockResolvedValue({ data: true });
    expect((await stripeWebhook(request(event))).status).toBe(200);
    expect(fixtures.rpc).toHaveBeenCalledExactlyOnceWith('apply_suite_subscription', {
      p_tenant: fixtures.tenant, p_product: 'analytics', p_checkout: fixtures.checkout, p_customer: fixtures.customer,
      p_subscription: fixtures.subscription, p_price: price, p_status: 'past_due',
      p_period_end: new Date((now + 86400) * 1000).toISOString(), p_event_at: now,
    });
  });
});
