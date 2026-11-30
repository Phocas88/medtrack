import { NextRequest, NextResponse } from 'next/server';
import type { AuthChangeEvent, Session, SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { middleware } from '@/middleware';
import {
  homepageRecoveryFragment, homepageRecoveryRedirect, readRecoveryLink, recoveryCompletePath, recoveryDestination,
} from '@/lib/password-recovery';
import { establishRecoverySession } from '@/lib/recovery-session';
import { updateSession } from '@/lib/supabase/middleware';

vi.mock('@/lib/supabase/middleware', () => ({ updateSession: vi.fn() }));

const site = 'https://invexiqs.com';
const session = { user: { id: 'recovery-fixture' } } as Session;
const code = '00000000-0000-4000-8000-000000000001';
const recoveryCookie = 'base64-' + Buffer.from(JSON.stringify('a'.repeat(64) + '/recovery')).toString('base64url');

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.supabase.co');
  vi.mocked(updateSession).mockResolvedValue(NextResponse.next());
});
afterEach(() => vi.unstubAllEnvs());

describe('password recovery routing', () => {
  it('routes a recognized recovery code that lands on the homepage back to the reset form', async () => {
    const incoming = new NextRequest(`${site}/?code=${code}&utm_source=mail`, {
      headers: { cookie: 'sb-fixture-auth-token-code-verifier=' + recoveryCookie + '; invexiqs_recovery_destination=site-traffic' },
    });
    const response = await middleware(incoming);
    expect(response.status).toBe(307);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('location')).toBe(`${site}/auth/reset?type=recovery&redirect=%2Fsite-traffic&code=${code}`);
    expect(updateSession).not.toHaveBeenCalled();
  });

  it('leaves a regular homepage visit and an unrelated authentication code alone', async () => {
    for (const path of ['/?utm_source=release', '/?code=' + code]) {
      const request = new NextRequest(site + path);
      const result = await middleware(request);
      expect(result.headers.get('location')).toBeNull();
      expect(updateSession).toHaveBeenCalledWith(request);
    }
  });

  it('offers recovery again when a recognized return contains an expired link error', () => {
    const url = new URL(site + '/?error_code=otp_expired&error_description=provider-message');
    expect(homepageRecoveryRedirect(url, true, 'supplier')?.href).toBe(site + '/auth/reset?type=recovery&portal=supplier&error=recovery_link_invalid');
  });

  it('keeps portal invitations on the reset form and strips destination overrides', () => {
    const url = new URL(site + '/?portal=customer&redirect=https%3A%2F%2Fexample.test#type=invite&access_token=fixture&refresh_token=fixture');
    const relay = homepageRecoveryFragment(url);
    expect(relay).toBe('/auth/reset?type=recovery&portal=customer' + url.hash);
    expect(readRecoveryLink(new URL(relay!, site))).toEqual({ kind: 'session', accessToken: 'fixture', refreshToken: 'fixture' });
    expect(recoveryCompletePath(recoveryDestination(url.searchParams))).toBe('/portal');
  });
});

describe('password recovery session confirmation', () => {
  function client(event: AuthChangeEvent, currentId = session.user.id) {
    let onChange: (event: AuthChangeEvent, session: Session | null) => void = () => {};
    const unsubscribe = vi.fn();
    const auth = {
      onAuthStateChange: vi.fn((callback: typeof onChange) => {
        onChange = callback;
        return { data: { subscription: { unsubscribe } } };
      }),
      getSession: vi.fn(async () => {
        onChange(event, session);
        return { data: { session }, error: null };
      }),
      getUser: vi.fn(async () => ({ data: { user: { id: currentId } }, error: null })),
      exchangeCodeForSession: vi.fn(),
    };
    return { auth: auth as unknown as SupabaseClient['auth'], unsubscribe };
  }

  it('uses the one completed SDK exchange and confirms that recovery belongs to the active account', async () => {
    const { auth, unsubscribe } = client('PASSWORD_RECOVERY');
    await expect(establishRecoverySession(auth, { kind: 'code' })).resolves.toBe(session.user.id);
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(auth.getUser).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('does not accept an already-signed-in session or a different account', async () => {
    const signedIn = client('INITIAL_SESSION');
    await expect(establishRecoverySession(signedIn.auth, { kind: 'code' })).resolves.toBeNull();
    expect(signedIn.auth.getUser).not.toHaveBeenCalled();
    await expect(establishRecoverySession(client('PASSWORD_RECOVERY', 'another-account').auth, { kind: 'code' })).resolves.toBeNull();
  });

  it('does not accept an empty recovery URL even with an existing session', async () => {
    const link = readRecoveryLink(new URL(site + '/auth/reset?type=recovery'))!;
    const { auth } = client('PASSWORD_RECOVERY');
    await expect(establishRecoverySession(auth, link)).resolves.toBeNull();
    expect(auth.getSession).not.toHaveBeenCalled();
  });
});
