import { NextResponse } from 'next/server';
import { inventorySession } from '@/lib/inventory-assistant';
import { enforceRateLimit } from '@/lib/distributed-rate-limit';
import { HttpError } from '@/lib/server-auth';
import { answerWarehouseQuestion, warehouseBrief, warehouseQuestion } from '@/lib/warehouse-ai';
import { warehousePriorities } from '@/lib/warehouse-priorities';

const headers = { 'Cache-Control': 'private, no-store' };
const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers });

export async function GET(request: Request) {
  try {
    const session = await inventorySession();
    await enforceRateLimit('inventory-alerts', session.userId, 12);
    if (new URL(request.url).searchParams.get('view') === 'priorities') {
      return reply(await warehousePriorities(session));
    }
    return reply(await warehouseBrief(session));
  } catch (error) {
    if (error instanceof HttpError) return reply({ error: error.message }, error.status);
    return reply({ error: 'Warehouse queues could not be loaded. Try again shortly.' }, 502);
  }
}

export async function POST(request: Request) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return reply({ error: 'Forbidden.' }, 403);
  try {
    const session = await inventorySession();
    await enforceRateLimit('inventory-ai', session.userId, 8);
    const body = warehouseQuestion.safeParse(await request.json().catch(() => null));
    if (!body.success) return reply({ error: 'Enter a question of up to 500 characters.' }, 400);
    return reply(await answerWarehouseQuestion(session, body.data));
  } catch (error) {
    if (error instanceof HttpError) return reply({ error: error.message }, error.status);
    return reply({ error: 'Warehouse AI couldn’t check the records. Try again shortly.' }, 502);
  }
}
