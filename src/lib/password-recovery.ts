export const recoveryDestinationCookie = 'invexiqs_recovery_destination';

export type RecoveryDestination = 'dashboard' | 'site-traffic' | 'supplier' | 'customer';

function validDestination(value: string | undefined): RecoveryDestination {
  return value === 'site-traffic' || value === 'supplier' || value === 'customer' ? value : 'dashboard';
}

export function recoveryDestination(query: URLSearchParams, remembered?: string): RecoveryDestination {
  const portal = query.get('portal');
  if (portal === 'supplier' || portal === 'customer') return portal;
  if (query.get('redirect') === '/site-traffic') return 'site-traffic';
  return validDestination(remembered);
}

export function recoveryResetPath(destination: RecoveryDestination, callback = false) {
  const query = new URLSearchParams();
  if (callback) query.set('type', 'recovery');
  if (destination === 'supplier' || destination === 'customer') query.set('portal', destination);
  if (destination === 'site-traffic') query.set('redirect', '/site-traffic');
  return query.size ? '/auth/reset?' + query : '/auth/reset';
}

export function recoveryCompletePath(destination: RecoveryDestination) {
  if (destination === 'supplier') return '/supplier-portal';
  if (destination === 'customer') return '/portal';
  return destination === 'site-traffic' ? '/site-traffic' : '/dashboard';
}

export function recoverySignInPath(destination: RecoveryDestination) {
  if (destination === 'supplier') return '/supplier-portal/login';
  if (destination === 'customer') return '/portal/login';
  return destination === 'site-traffic' ? '/auth/login?redirect=%2Fsite-traffic' : '/auth/login';
}

function recoveryError(params: URLSearchParams) {
  return params.has('error') || params.has('error_code') || params.has('error_description');
}

export function hasRecoveryQuery(query: URLSearchParams) {
  return query.get('type') === 'recovery' || query.has('code');
}

export function homepageRecoveryRedirect(url: URL, verifierIsForRecovery: boolean, remembered?: string) {
  const query = url.searchParams;
  const recovery = query.get('type') === 'recovery' ||
    (verifierIsForRecovery && (query.has('code') || recoveryError(query)));
  if (url.pathname !== '/' || !recovery) return null;

  const target = new URL(recoveryResetPath(recoveryDestination(query, remembered), true), url.origin);
  if (recoveryError(query)) target.searchParams.set('error', 'recovery_link_invalid');
  else {
    const code = query.get('code');
    const token = query.get('token_hash');
    if (code) target.searchParams.set('code', code);
    else if (token) target.searchParams.set('token_hash', token);
  }
  return target;
}

export type RecoveryLink =
  | { kind: 'code' }
  | { kind: 'token'; tokenHash: string }
  | { kind: 'session'; accessToken: string; refreshToken: string }
  | { kind: 'invalid' };

function hasRecoveryFragment(fragment: URLSearchParams) {
  const type = fragment.get('type');
  return type === 'recovery' || type === 'invite';
}

export function readRecoveryLink(url: URL): RecoveryLink | null {
  const query = url.searchParams;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const type = query.get('type');
  if (!hasRecoveryQuery(query) && !hasRecoveryFragment(fragment)) return null;
  if (recoveryError(query) || recoveryError(fragment)) return { kind: 'invalid' };
  if (query.get('code')) return { kind: 'code' };
  const tokenHash = query.get('token_hash');
  if (type === 'recovery' && tokenHash) return { kind: 'token', tokenHash };
  const accessToken = fragment.get('access_token');
  const refreshToken = fragment.get('refresh_token');
  if (hasRecoveryFragment(fragment) && accessToken && refreshToken) {
    return { kind: 'session', accessToken, refreshToken };
  }
  return { kind: 'invalid' };
}

export function homepageRecoveryFragment(url: URL, remembered?: string) {
  if (url.pathname !== '/') return null;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const target = recoveryResetPath(recoveryDestination(url.searchParams, remembered), true);
  if (remembered !== undefined && fragment.get('error_code') === 'otp_expired') {
    return target + '&error=recovery_link_invalid';
  }
  return hasRecoveryFragment(fragment) ? target + url.hash : null;
}
