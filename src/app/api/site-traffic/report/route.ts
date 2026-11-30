import { NextResponse } from 'next/server';
import { HttpError } from '@/lib/server-auth';
import { requireTrafficOwner } from '@/lib/site-traffic-server';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  try {
    const service = await requireTrafficOwner();
    const params = new URL(request.url).searchParams;
    const days = Number(params.get('days') ?? '7');
    const zone = params.get('zone') ?? 'UTC';
    if (![1, 7, 30, 90].includes(days) || !/^[A-Za-z0-9_+/-]{1,64}$/.test(zone)) {
      return NextResponse.json({ error: 'Choose a supported report period and time zone.' }, { status: 400, headers });
    }
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); } catch {
      return NextResponse.json({ error: 'Choose a supported time zone.' }, { status: 400, headers });
    }
    const { data, error } = await service.rpc('site_traffic_report', { p_days: days, p_zone: zone });
    if (error) throw error;
    return NextResponse.json(data, { headers });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 502;
    return NextResponse.json({ error: error instanceof HttpError ? error.message : 'Could not load the site traffic report.' },
      { status, headers });
  }
}
