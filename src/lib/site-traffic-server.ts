import 'server-only';

import { z } from 'zod';
import { canonicalSiteOrigin } from '@/lib/public-site';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { HttpError } from '@/lib/server-auth';
import { readTrafficCookie, trafficChoice, trafficChoiceCookie, trafficIdentityCookie } from '@/lib/site-traffic';

const uuid = z.string().uuid();
type TrafficEvent = 'page' | 'pricing' | 'engagement' | 'remember' | 'signup' | 'demo' | 'inquiry';
type Attribution = { referrer?: string; utmSource?: string; utmMedium?: string; utmCampaign?: string };

export function isTrafficOrigin(request: Request) {
  return process.env.VERCEL_ENV === 'production' && request.headers.get('origin') === canonicalSiteOrigin
    && request.headers.get('sec-fetch-site') !== 'cross-site';
}

export function ignoresTraffic(request: Request) {
  const userAgent = request.headers.get('user-agent') ?? '';
  return request.headers.get('dnt') === '1' || request.headers.get('sec-gpc') === '1'
    || !userAgent || /(?:bot\b|crawler|spider|preview|headless|slurp|facebookexternalhit|curl\/|wget\/)/i.test(userAgent);
}

function locationText(value: string | null) {
  if (!value) return null;
  try {
    return decodeURIComponent(value).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) || null;
  } catch {
    return null;
  }
}

function coordinate(value: string | null, max: number) {
  if (!value?.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= max ? Math.round(number * 10) / 10 : null;
}

function tag(value: string | undefined) {
  return value && /^[a-z0-9][a-z0-9_ .-]{0,63}$/i.test(value) ? value.toLowerCase() : null;
}

function referrerHost(value: string | undefined) {
  const host = value?.toLowerCase().replace(/^www\./, '');
  if (!host || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || host === 'invexiqs.com'
    || host.endsWith('.invexiqs.com') || host === 'stokora.vercel.app') return null;
  return host;
}

function channel(referrer: string | null, medium: string | null, source: string | null) {
  if (medium && /^(?:cpc|ppc|paid(?:[-_ ]?(?:social|search))?|display|cpm)$/.test(medium)) return 'Paid campaign';
  if (medium === 'email') return 'Email';
  if (medium === 'organic' || (referrer && /(?:^|\.)(?:google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.yahoo\.com)$/.test(referrer))) {
    return 'Organic search';
  }
  if (medium === 'social' || [source, referrer].some(value =>
    value && /(?:^|\.)(?:linkedin(?:\.com)?|lnkd\.in|reddit(?:\.com)?|redd\.it|facebook\.com|instagram\.com|x\.com|t\.co|youtube\.com)$/.test(value))) {
    return 'Social';
  }
  if (source || medium) return 'Tagged campaign';
  return referrer ? 'Referral' : 'Direct';
}

export function siteTrafficContext(headers: Headers, attribution: Attribution) {
  const userAgent = headers.get('user-agent') ?? '';
  const country = headers.get('x-vercel-ip-country')?.toUpperCase();
  const city = locationText(headers.get('x-vercel-ip-city'));
  const referrer = referrerHost(attribution.referrer);
  const source = tag(attribution.utmSource);
  const medium = tag(attribution.utmMedium);
  const campaign = tag(attribution.utmCampaign);
  const os = /iPhone|iPad|iPod/i.test(userAgent) ? 'iOS'
    : /Android/i.test(userAgent) ? 'Android' : /Windows/i.test(userAgent) ? 'Windows'
    : /CrOS/i.test(userAgent) ? 'ChromeOS' : /Macintosh|Mac OS/i.test(userAgent) ? 'macOS'
    : /Linux/i.test(userAgent) ? 'Linux' : 'Other';
  const device = /iPad|Tablet/i.test(userAgent) || (os === 'Android' && !/Mobile/i.test(userAgent)) ? 'Tablet'
    : /Mobile|iPhone|iPod/i.test(userAgent) ? 'Mobile' : 'Desktop';
  const browser = /Edg(?:e|A|iOS)?\//i.test(userAgent) ? 'Edge' : /SamsungBrowser\//i.test(userAgent) ? 'Samsung Internet'
    : /OPR\/|Opera/i.test(userAgent) ? 'Opera' : /Firefox\/|FxiOS\//i.test(userAgent) ? 'Firefox'
    : /Chrome\/|CriOS\//i.test(userAgent) ? 'Chrome' : /Safari\//i.test(userAgent) ? 'Safari' : 'Other';
  return {
    country: country && /^[A-Z]{2}$/.test(country) && country !== 'XX' ? country : null,
    region: locationText(headers.get('x-vercel-ip-country-region')),
    city,
    latitude: city ? coordinate(headers.get('x-vercel-ip-latitude'), 90) : null,
    longitude: city ? coordinate(headers.get('x-vercel-ip-longitude'), 180) : null,
    origin: channel(referrer, medium, source),
    referrer,
    campaign: campaign ? [source, medium, campaign].filter(Boolean).join(' / ') : source,
    device, browser, os,
  };
}

export function getTrafficIdentity(request: Request) {
  const cookies = request.headers.get('cookie') ?? '';
  const [browser, session] = readTrafficCookie(cookies, trafficIdentityCookie)?.split('.') ?? [];
  return {
    choice: trafficChoice(readTrafficCookie(cookies, trafficChoiceCookie)),
    browser: uuid.safeParse(browser).data ?? null,
    session: uuid.safeParse(session).data ?? null,
  };
}

export async function recordSiteTraffic(request: Request, input: {
  id: string; kind: TrafficEvent; path: string; session?: string | null; seconds?: number; attribution?: Attribution;
  remember?: boolean;
}) {
  const identity = getTrafficIdentity(request);
  const remember = input.remember ?? identity.choice === 'allow';
  const { data, error } = await createServiceClient().rpc('record_site_traffic', {
    p_event: input.id,
    p_kind: input.kind,
    p_path: input.path,
    p_session: input.kind === 'engagement' ? input.session ?? null
      : (remember ? identity.session : null) ?? input.session ?? null,
    p_browser: remember ? identity.browser : null,
    p_remember: remember,
    p_context: siteTrafficContext(request.headers, input.attribution ?? {}),
    p_seconds: input.seconds ?? 0,
  });
  if (error?.code === '23505') return null;
  if (error) throw error;
  return data as { session: string | null; browser: string | null } | null;
}

export async function recordTrafficConversion(
  request: Request, kind: 'demo' | 'inquiry', path: string, visit?: string | null,
) {
  if (!isTrafficOrigin(request) || ignoresTraffic(request) || getTrafficIdentity(request).choice === 'off') return;
  try {
    await recordSiteTraffic(request, { id: crypto.randomUUID(), kind, path, session: uuid.safeParse(visit).data });
  } catch (error) {
    console.error('Site conversion measurement failed', {
      kind, code: error && typeof error === 'object' && 'code' in error ? error.code : undefined,
    });
  }
}

export async function requireTrafficOwner() {
  const client = await createClient();
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) throw new HttpError(401, 'Sign in to view site traffic.');
  if (!user.email_confirmed_at || user.is_anonymous || user.app_metadata?.invexiqs_demo_until !== undefined) {
    throw new HttpError(403, 'Site traffic is available to authorized site owners.');
  }
  const service = createServiceClient();
  const { data: owner, error: ownerError } = await service.from('site_traffic_owners')
    .select('user_id').eq('user_id', user.id).maybeSingle();
  if (ownerError) throw ownerError;
  if (!owner) throw new HttpError(403, 'Site traffic is available to authorized site owners.');
  return service;
}
