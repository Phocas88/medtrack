import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/inventory-assistant/route';
import { GET as dashboardPriorities } from '@/app/api/warehouse-priorities/route';

const { getUser, from, rpc, rateLimit, askOpenAI } = vi.hoisted(() => ({
  getUser: vi.fn(), from: vi.fn(), rpc: vi.fn(), rateLimit: vi.fn(), askOpenAI: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser }, from, rpc }) }));
vi.mock('@/lib/distributed-rate-limit', () => ({ enforceRateLimit: rateLimit }));
vi.mock('@/lib/warehouse-openai', () => ({ askOpenAI }));

const user = { id: 'manager', app_metadata: {} };
const manager = { tenant_id: 'warehouse-a', role: 'manager', is_active: true, access_level: 'full' };
const demo = { ...user, app_metadata: { invexiqs_demo_until: '2026-11-30T16:00:00Z' } };
const endpoint = 'https://invexiqs.com/api/inventory-assistant';

function query(data: unknown, count?: number) {
  return Object.assign(Promise.resolve({ data, count, error: null }), {
    eq: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), lt: vi.fn().mockReturnThis(),
    gt: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    ilike: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockReturnThis(),
  });
}

function ask(question: string, reference?: { kind: string; value: string }) {
  return POST(new Request(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, reference }),
  }));
}

const queries = new Map<string, ReturnType<typeof query>>();

describe('Warehouse AI account and record scope', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T15:00:00Z'));
    vi.stubEnv('OPENAI_API_KEY', 'fixture');
    vi.stubEnv('Stokora_AI_Key', '');
    queries.clear();
    queries.set('users', query(manager));
    for (const table of ['sales_orders', 'purchase_orders', 'scan_tasks', 'cycle_counts', 'lots', 'products', 'bin_inventory']) {
      queries.set(table, query([], 0));
    }
    from.mockImplementation((table: string) => {
      const response = queries.get(table);
      if (!response) throw new Error('Unexpected queried table ' + table);
      return response;
    });
    getUser.mockResolvedValue({ data: { user }, error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it.each([
    { label: 'signed-out visitors', identity: null, profile: manager, status: 401 },
    { label: 'public demo sessions', identity: demo, profile: manager, status: 403 },
    { label: 'anonymous Auth identities', identity: { ...user, is_anonymous: true }, profile: manager, status: 403 },
    { label: 'disabled profiles', identity: user, profile: { ...manager, is_active: false }, status: 403 },
    { label: 'scanner-only profiles', identity: user, profile: { ...manager, access_level: 'scanner_only' }, status: 403 },
    { label: 'staff profiles', identity: user, profile: { ...manager, role: 'staff' }, status: 403 },
  ])('denies $label before any AI or warehouse queries', async ({ identity, profile, status }) => {
    getUser.mockResolvedValue({ data: { user: identity }, error: null });
    queries.set('users', query(profile));
    const results = await Promise.all([
      GET(new Request(endpoint)), GET(new Request(endpoint + '?view=priorities')), ask('Build my shift briefing'),
    ]);
    expect(results.map(response => response.status)).toEqual([status, status, status]);
    expect(results.every(response => response.headers.get('cache-control') === 'private, no-store')).toBe(true);
    expect(from.mock.calls.every(([table]) => table === 'users')).toBe(true);
    expect(rateLimit).not.toHaveBeenCalled();
    expect(askOpenAI).not.toHaveBeenCalled();
  });

  it('keeps read-only dashboard queues available inside the demo', async () => {
    getUser.mockResolvedValue({ data: { user: demo }, error: null });
    const result = await dashboardPriorities();
    expect(result.status).toBe(200);
    expect((await result.json()).map((queue: { id: string }) => queue.id)).toEqual(['orders', 'receipts', 'putaway', 'counts']);
    expect(askOpenAI).not.toHaveBeenCalled();
  });

  it('uses current tenant records and precise elapsed hours even while the model is unavailable', async () => {
    queries.set('sales_orders', query([{ id: 'order-id', order_number: 'SO-1046', updated_at: '2026-11-28T10:00:00Z' }], 1));
    queries.set('scan_tasks', query([{ id: 'putaway-id', title: 'Receiving dock', created_at: '2026-11-29T10:00:00Z' }], 1));
    queries.set('cycle_counts', query([{ id: 'count-id', count_number: 'CC-107', planned_date: '2026-11-29', status: 'pending_review' }], 1));
    askOpenAI.mockRejectedValue(new Error('Model unavailable'));

    const response = await ask('Build my shift briefing');
    const brief = await response.json();
    expect(response.status).toBe(200);
    expect(brief).toMatchObject({ title: 'Shift briefing', summary: '3 open exceptions across 3 warehouse queues.', brief: true });
    expect(brief.queues).toHaveLength(6);
    expect(brief.queues[0].records[0]).toMatchObject({ href: '/ship?order=order-id', detail: '53 h since last order update' });
    expect(brief.queues[2].records[0].detail).toContain('29 h open');
    expect(brief.queues[3].records[0].label).toBe('CC-107');
    for (const [table, request] of queries) {
      if (table !== 'users' && table !== 'bin_inventory') expect(request.eq).toHaveBeenCalledWith('tenant_id', 'warehouse-a');
    }
    expect(askOpenAI).toHaveBeenCalledTimes(1);
    expect(askOpenAI.mock.calls[0][2]).not.toContain('order-id');
  });

  it('rechecks the referenced order and explains its actual reservation shortage', async () => {
    queries.set('sales_orders', query([{ id: 'order-id', order_number: 'SO-1046', status: 'picking', updated_at: '2026-11-28T10:00:00Z' }]));
    queries.set('sales_order_lines', query([{
      product_id: 'product-id', quantity_ordered: 24, quantity_shipped: 0,
      product: { sku: 'BTL-750', is_archived: false, is_serial_tracked: false },
    }]));
    queries.set('lots', query([{ id: 'lot-id', quantity_on_hand: 20, holds: [] }]));
    queries.set('bin_inventory', query([{ lot_id: 'lot-id', bin: { bin_code: 'C-03-01' } }]));
    rpc.mockResolvedValue({ data: [{ product_id: 'product-id', on_hand: 20, reserved_other: 8, reserved_for_order: 4 }], error: null });
    askOpenAI.mockResolvedValueOnce(JSON.stringify({ task: 'order', value: '' }))
      .mockResolvedValueOnce(JSON.stringify({ takeaway: 'BTL-750 is short 12 units.', nextSteps: ['Check incoming BTL-750 stock.'] }));

    const response = await ask('How many units are available to this order?', { kind: 'order', value: 'SO-1046' });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({
      reference: { kind: 'order', value: 'SO-1046' },
      order: { lines: [{ sku: 'BTL-750', eligibleOnHand: 20, availableToOrder: 12, reservedElsewhere: 8, shortage: 12, bins: ['C-03-01'] }] },
      insight: { takeaway: 'BTL-750 is short 12 units.' },
    });
    expect(queries.get('sales_orders')?.eq).toHaveBeenCalledWith('tenant_id', 'warehouse-a');
    expect(queries.get('sales_orders')?.ilike).toHaveBeenCalledWith('order_number', 'SO-1046');
    expect(rpc).toHaveBeenCalledWith('order_reservation_status', { p_order: 'order-id' });
  });

  it('never looks up an identifier invented by the model', async () => {
    askOpenAI.mockResolvedValueOnce(JSON.stringify({ task: 'sku', value: 'OTHER-SKU' }));
    const response = await ask('Can you check this stock?');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ title: 'Enter an exact SKU' });
    expect(from.mock.calls).toEqual([['users']]);
  });
});
