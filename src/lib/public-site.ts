export const canonicalSiteOrigin = 'https://invexiqs.com';
export const legacySiteHost = 'stokora.vercel.app';

export const publicSiteOrigin = (() => {
  try {
    const configured = new URL(process.env.NEXT_PUBLIC_APP_URL || canonicalSiteOrigin);
    if (configured.hostname === legacySiteHost) return canonicalSiteOrigin;
    return ['http:', 'https:'].includes(configured.protocol) ? configured.origin : canonicalSiteOrigin;
  } catch {
    return canonicalSiteOrigin;
  }
})();

export function safeReturnTo(value: string | null) {
  if (value && /^\/(?!\/)[a-zA-Z0-9/_-]*$/.test(value)) return value;
  return '/dashboard';
}

function emailAddress(value: string | undefined) {
  const address = value?.trim();
  return address && /^[^\s<>"@]+@[^\s<>"@]+\.[^\s<>"@]+$/.test(address) ? address : undefined;
}

export const publicSupportAddress = emailAddress(process.env.NEXT_PUBLIC_SUPPORT_EMAIL);
export const publicPrivacyAddress = emailAddress(process.env.NEXT_PUBLIC_PRIVACY_EMAIL);
