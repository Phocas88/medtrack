export const demoSessionDuration = 2 * 60 * 60 * 1000;

export function demoSessionExpiry(user?: { app_metadata?: Record<string, unknown> } | null) {
  const expiry = user?.app_metadata?.invexiqs_demo_until;
  return typeof expiry === 'string' && Number.isFinite(Date.parse(expiry)) ? expiry : null;
}
