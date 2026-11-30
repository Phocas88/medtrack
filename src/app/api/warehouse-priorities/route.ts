import { NextResponse } from 'next/server';
import { enforceRateLimit } from '@/lib/distributed-rate-limit';
import { inventorySession } from '@/lib/inventory-assistant';
import { HttpError } from '@/lib/server-auth';
import { warehousePriorities } from '@/lib/warehouse-priorities';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET() {
  try {
    const session = await inventorySession({ allowDemo: true });
    await enforceRateLimit('inventory-alerts', session.userId, 12);
    return NextResponse.json(await warehousePriorities(session), { headers });
  } catch (error) {
    const known = error instanceof HttpError;
    return NextResponse.json({ error: known ? error.message : 'Shift priorities could not be loaded.' },
      { status: known ? error.status : 502, headers });
  }
}
