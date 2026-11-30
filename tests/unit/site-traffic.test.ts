import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/site-traffic/report/route';
import { POST } from '@/app/api/site-traffic/route';
import { trafficChoiceCookie, trafficIdentityCookie } from '@/lib/site-traffic';

const { getUser, lookup, rpc, rateLimit } = vi.hoisted(() => ({
  getUser: vi.fn(), lookup: vi.fn(), rpc: vi.fn(), rateLimit: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser } }) }));
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: lookup }) }) }), rpc,
}) }));
vi.mock('@/lib/distributed-rate-limit', () => ({ enforceRateLimit: rateLimit }));

const site = 'https://invexiqs.com';
const visitor = '20000000-0000-4000-8000-000000000001';
const visit = '20000000-0000-4000-8000-000000000002';
const event = '20000000-0000-4000-8000-000000000003';
const account = { id: 'owner-fixture', email_confirmed_at: '2026-11-30', app_metadata: {} };
const view = { id: event, kind: 'page', path: '/' };

function send(body: object, headers = {}) {
  return POST(new Request(site + '/api/site-traffic', {
    method: 'POST',
    headers: {
      origin: site, 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Mobile) Chrome/120.0.0.0 Safari/537.36',
      ...headers,
    },
    body: JSON.stringify(body),
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('VERCEL_ENV', 'production');
  getUser.mockResolvedValue({ data: { user: account }, error: null });
  lookup.mockResolvedValue({ data: null, error: null });
  rpc.mockResolvedValue({ data: { session: visit, browser: null }, error: null });
});
afterEach(() => vi.unstubAllEnvs());

it('measures public traffic with rounded geolocation and no recognition cookie by default', async () => {
  const response = await send({ ...view, referrer: 'www.linkedin.com', utmCampaign: 'june-launch' }, {
    'x-vercel-ip-country': 'CA', 'x-vercel-ip-city': 'Montr%C3%A9al',
    'x-vercel-ip-latitude': '45.511', 'x-vercel-ip-longitude': '-73.567',
    'x-vercel-forwarded-for': '192.0.2.1',
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(rpc).toHaveBeenCalledWith('record_site_traffic', expect.objectContaining({
    p_remember: false, p_browser: null, p_context: expect.objectContaining({
      city: 'Montréal', country: 'CA', latitude: 45.5, longitude: -73.6, origin: 'Social',
      campaign: 'june-launch', referrer: 'linkedin.com', device: 'Mobile', os: 'Android',
    }),
  }));
  expect(JSON.stringify(rpc.mock.calls[0])).not.toContain('192.0.2.1');
});

it('sets an HttpOnly browser cookie after opt-in and clears it when disabled', async () => {
  rpc.mockResolvedValue({ data: { browser: visitor, session: visit }, error: null });
  const allowed = await send({ kind: 'preference', value: 'allow', path: '/', session: visit });
  expect(allowed.headers.get('set-cookie')).toContain(trafficIdentityCookie + '=' + visitor + '.' + visit);
  expect(allowed.headers.get('set-cookie')).toContain('HttpOnly');
  const disabled = await send({ kind: 'preference', value: 'off', path: '/' });
  expect(disabled.headers.get('set-cookie')).toContain(trafficChoiceCookie + '=off');
  expect(disabled.headers.get('set-cookie')).toContain(trafficIdentityCookie + '=;');
  expect(rpc).toHaveBeenCalledTimes(1);
});

it('ignores opted-out traffic and rejects private paths and cross-site submissions', async () => {
  expect((await send(view, { dnt: '1' })).status).toBe(204);
  expect((await send(view, { 'sec-gpc': '1' })).status).toBe(204);
  expect((await send(view, { cookie: trafficChoiceCookie + '=off' })).status).toBe(204);
  expect((await send({ ...view, path: '/dashboard' })).status).toBe(400);
  expect((await send(view, { origin: 'https://other.example' })).status).toBe(403);
  expect(rateLimit).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});

it('checks the verified site owner before returning report data', async () => {
  const request = new Request(site + '/api/site-traffic/report?days=30&zone=America%2FNew_York');
  expect((await GET(request)).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();

  getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
  expect((await GET(request)).status).toBe(401);
  getUser.mockResolvedValueOnce({ data: { user: { ...account, app_metadata: { invexiqs_demo_until: '2026-12-01' } } }, error: null });
  expect((await GET(request)).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();

  lookup.mockResolvedValue({ data: { user_id: account.id }, error: null });
  const result = await GET(request);
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(rpc).toHaveBeenCalledWith('site_traffic_report', { p_days: 30, p_zone: 'America/New_York' });
});
