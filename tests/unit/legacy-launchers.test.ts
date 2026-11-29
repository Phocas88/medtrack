import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updateSession } from '@/lib/supabase/middleware';
import { middleware } from '@/middleware';

vi.mock('@/lib/supabase/middleware', () => ({ updateSession: vi.fn() }));

describe('legacy launcher and install URLs', () => {
  beforeEach(() => {
    vi.mocked(updateSession).mockClear();
  });

  it.each([
    ['GET', '/dashboard?view=orders'],
    ['HEAD', '/install'],
    ['GET', '/demo'],
    ['GET', '/auth/login?redirect=%2Fdashboard'],
    ['GET', '/downloads/invexiqs-wms-windows-preview.exe'],
  ])('moves %s %s to the Invexiqs domain', async (method, path) => {
    const request = new NextRequest(`https://stokora.vercel.app${path}`, { method });
    const response = await middleware(request);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(`https://invexiqs.com${path}`);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(updateSession).not.toHaveBeenCalled();
  });

  it.each([
    ['https://invexiqs.com', 'GET', '/dashboard'],
    ['https://stokora.vercel.app', 'POST', '/dashboard'],
    ['https://stokora.vercel.app', 'GET', '/api/shopify/callback'],
    ['https://stokora.vercel.app', 'POST', '/api/shipping/webhook'],
    ['https://stokora.vercel.app', 'GET', '/auth/callback'],
  ])('uses the usual handling for %s %s %s', async (origin, method, path) => {
    const request = new NextRequest(`${origin}${path}`, { method });
    const expected = NextResponse.next();
    vi.mocked(updateSession).mockResolvedValueOnce(expected);

    expect(await middleware(request)).toBe(expected);
    expect(updateSession).toHaveBeenCalledWith(request);
  });
});
