import { NextResponse } from 'next/server';
import { z } from 'zod';
import { enforceRateLimit } from '@/lib/distributed-rate-limit';
import { HttpError } from '@/lib/server-auth';
import { isTrafficPath, trafficChoiceCookie, trafficIdentityCookie } from '@/lib/site-traffic';
import { getTrafficIdentity, ignoresTraffic, isTrafficOrigin, recordSiteTraffic } from '@/lib/site-traffic-server';

const uuid = z.string().uuid();
const trafficPath = z.string().max(100).refine(isTrafficPath);
const eventSchema = z.object({
  id: uuid,
  kind: z.enum(['page', 'pricing', 'engagement', 'signup']),
  path: trafficPath,
  session: uuid.optional(),
  seconds: z.number().int().min(1).max(1800).optional(),
  referrer: z.string().max(253).optional(),
  utmSource: z.string().max(64).optional(),
  utmMedium: z.string().max(64).optional(),
  utmCampaign: z.string().max(64).optional(),
}).strict();
const preferenceSchema = z.object({
  kind: z.literal('preference'),
  value: z.enum(['allow', 'aggregate', 'off']),
  path: trafficPath,
  session: uuid.optional(),
}).strict();

const headers = { 'Cache-Control': 'private, no-store' };
const cookieOptions = { secure: true, sameSite: 'lax' as const, path: '/' };
const ninetyDays = 90 * 86400;

function setIdentity(response: NextResponse, browser: string, session: string) {
  response.cookies.set(trafficIdentityCookie, browser + '.' + session, { ...cookieOptions, httpOnly: true, maxAge: ninetyDays });
}

export async function POST(request: Request) {
  if (!isTrafficOrigin(request)) return new NextResponse(null, { status: 403, headers });
  if (!request.headers.get('content-type')?.startsWith('application/json')) return new NextResponse(null, { status: 415, headers });
  if (Number(request.headers.get('content-length')) > 2048) return new NextResponse(null, { status: 413, headers });

  try {
    const body = await request.json().catch(() => null);
    const preference = preferenceSchema.safeParse(body);
    const event = eventSchema.safeParse(body);
    if (!preference.success && !event.success) return new NextResponse(null, { status: 400, headers });
    if (event.success && (ignoresTraffic(request) || getTrafficIdentity(request).choice === 'off')) return new NextResponse(null, { status: 204, headers });

    const address = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim().slice(0, 80) || 'unknown';
    await enforceRateLimit('site-traffic', address, 90, 60);

    if (preference.success) {
      const { value, path, session } = preference.data;
      const choice = ignoresTraffic(request) && value === 'allow' ? 'off' : value;
      const result = choice === 'allow'
        ? await recordSiteTraffic(request, { id: crypto.randomUUID(), kind: 'remember', path, session, remember: true })
        : null;
      const response = NextResponse.json({ choice, session: result?.session }, { headers });
      response.cookies.set(trafficChoiceCookie, choice, { ...cookieOptions, maxAge: ninetyDays });
      if (choice !== 'allow') {
        response.cookies.set(trafficIdentityCookie, '', { ...cookieOptions, httpOnly: true, maxAge: 0 });
      } else if (result?.browser && result?.session) setIdentity(response, result.browser, result.session);
      return response;
    }
    if (!event.success) return new NextResponse(null, { status: 400, headers });

    const { id, kind, path, session, seconds, ...attribution } = event.data;
    if (kind === 'engagement' && (!session || !seconds)) return new NextResponse(null, { status: 400, headers });
    if (kind === 'signup' && path !== '/auth/signup') return new NextResponse(null, { status: 400, headers });
    const result = await recordSiteTraffic(request, { id, kind, path, session, seconds, attribution });
    if (!result?.session) return new NextResponse(null, { status: 204, headers });

    const response = NextResponse.json({ session: result.session }, { headers });
    if (result.browser) setIdentity(response, result.browser, result.session);
    return response;
  } catch (error) {
    if (error instanceof HttpError) return new NextResponse(null, { status: error.status, headers });
    console.error('Site traffic measurement failed', { code: error && typeof error === 'object' && 'code' in error ? error.code : undefined });
    return new NextResponse(null, { status: 503, headers });
  }
}
