import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { TrafficReport } from '@/lib/site-traffic';

let db: PGlite;
const location = {
  city: 'Raleigh', region: 'NC', country: 'US', latitude: 35.8, longitude: -78.6,
  origin: 'Social', referrer: 'linkedin.com', campaign: 'linkedin / social / launch', device: 'Mobile', browser: 'Chrome', os: 'Android',
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    grant usage on schema public to anon, authenticated, service_role;`);
  await db.exec(readFileSync('supabase/migrations/00079_site_traffic.sql', 'utf8'));
});
beforeEach(async () => {
  await db.exec('reset role; truncate site_traffic_sessions, site_traffic_browsers cascade; set role service_role;');
});
afterAll(async () => { await db?.close(); });

async function record(kind: string, options: {
  session?: string | null; browser?: string | null; event?: string; remember?: boolean; seconds?: number; path?: string;
} = {}) {
  const event = options.event ?? randomUUID();
  const result = await db.query<{ result: { session: string; browser: string | null } | null }>(
    'select record_site_traffic($1,$2,$3,$4,$5,$6,$7,$8) result',
    [event, kind, options.path ?? '/', options.session ?? null, options.browser ?? null, options.remember ?? false,
      JSON.stringify(location), options.seconds ?? 0],
  );
  return { event, ...result.rows[0].result };
}

async function report(days = 7, zone = 'America/New_York') {
  return (await db.query<{ report: TrafficReport }>('select site_traffic_report($1,$2) report', [days, zone])).rows[0].report;
}

describe('site traffic visit measurement', () => {
  it('counts aggregate visits, individual pages and each conversion visit once', async () => {
    const first = await record('page');
    expect(first.browser).toBeNull();
    expect(first.session).toBeTruthy();
    const visit = { session: first.session };
    await record('page', { ...visit, path: '/suite' });
    await record('page', { ...visit, event: first.event });
    await record('engagement', { ...visit, event: first.event, seconds: 25 });
    await record('engagement', { ...visit, event: first.event, seconds: 17 });
    await record('pricing', visit);
    await record('pricing', visit);
    await record('demo', visit);
    await record('inquiry', visit);
    const result = await report();
    expect(result.totals).toMatchObject({
      sessions: 1, pageviews: 2, engaged: 1, converting: 1, engagedSeconds: 25, measuredSessions: 1, recognizedSessions: 0,
    });
    expect(result.actions).toEqual({ pricing: 1, demo: 1, signup: 0, inquiry: 1 });
    expect(result.groups.entries).toMatchObject([{ label: '/', sessions: 1 }]);
    expect(result.groups.exits).toMatchObject([{ label: '/suite', sessions: 1 }]);
    expect(result.cities).toMatchObject([{ city: 'Raleigh', country: 'US', sessions: 1, latitude: 35.8 }]);
    expect(result.groups.campaigns).toMatchObject([{ label: 'linkedin / social / launch', sessions: 1 }]);
    expect(result.daily).toHaveLength(7);
    expect(result.hours.reduce((total, hour) => total + hour.sessions, 0)).toBe(1);
  });

  it('recognizes consenting browsers across visits and keeps existing conversion attribution', async () => {
    const first = await record('page');
    const accepted = await record('remember', { session: first.session, remember: true });
    expect(accepted.session).toBe(first.session);
    expect(accepted.browser).toBeTruthy();
    await db.query("update site_traffic_sessions set last_seen=now()-interval '31 minutes' where id=$1", [first.session]);
    const returned = await record('page', { session: accepted.session, browser: accepted.browser, remember: true });
    expect(returned.session).not.toBe(first.session);
    expect(returned.browser).toBe(accepted.browser);
    await record('signup', { session: returned.session, browser: returned.browser, remember: true, path: '/auth/signup' });
    const result = await report();
    expect(result.audience).toEqual({ identified: 1, new: 1, returning: 0, repeat: 1 });
    expect(result.totals).toMatchObject({ sessions: 2, pageviews: 2, recognizedSessions: 2, returningSessions: 1 });
    expect(result.recent.map(row => row.is_returning)).toEqual([true, false]);
    expect(new Set(result.recent.map(row => row.browser_code)).size).toBe(1);

    await db.query("update site_traffic_browsers set first_seen=now()-interval '10 days' where id=$1", [accepted.browser]);
    expect((await report()).audience).toEqual({ identified: 1, new: 0, returning: 1, repeat: 1 });
  });

  it('cleans old visits, events and inactive browser identifiers', async () => {
    const first = await record('page', { remember: true });
    await db.query("update site_traffic_sessions set started_at=now()-interval '91 days' where id=$1", [first.session]);
    await db.query("update site_traffic_browsers set last_seen=now()-interval '91 days' where id=$1", [first.browser]);
    await db.query('select purge_site_traffic()');
    expect((await db.query('select * from site_traffic_sessions')).rows).toHaveLength(0);
    expect((await db.query('select * from site_traffic_events')).rows).toHaveLength(0);
    expect((await db.query('select * from site_traffic_browsers')).rows).toHaveLength(0);
  });

  it.each(['anon', 'authenticated'])('keeps records and reports away from %s', async (role) => {
    await db.exec('reset role; set role ' + role);
    await expect(db.query('select * from site_traffic_sessions')).rejects.toThrow('permission denied');
    await expect(db.query("select site_traffic_report(7,'UTC')")).rejects.toThrow('permission denied');
    await expect(record('page')).rejects.toThrow('permission denied');
  });
});
