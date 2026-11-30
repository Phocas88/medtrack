import { getSuiteProduct, type SuiteProductId } from './product-suite';

export const demoSessionDuration = 2 * 60 * 60 * 1000;

export function demoSessionExpiry(user?: { app_metadata?: Record<string, unknown> } | null) {
  const expiry = user?.app_metadata?.invexiqs_demo_until;
  return typeof expiry === 'string' && Number.isFinite(Date.parse(expiry)) ? expiry : null;
}

export function demoProduct(value: unknown): SuiteProductId | undefined {
  return typeof value === 'string' ? getSuiteProduct(value)?.slug : undefined;
}

export function demoWorkspacePath(product?: SuiteProductId) {
  return product ? `/suite-workspace/${product}` : '/dashboard';
}

export function demoNoticePath(notice: 'signed-in' | 'busy' | 'unavailable' | 'harborline', product?: SuiteProductId) {
  const params = new URLSearchParams({ notice });
  if (product) params.set('product', product);
  return `/demo?${params}`;
}
