import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { HttpError, requireUser, routeError } from '@/lib/server-auth';
import { readBoundedJson } from '@/lib/request-json';
import { uuid } from '@/lib/security';
import { parseSetupCsv } from '@/lib/setup-csv';
import { createClient } from '@/lib/supabase/server';

const input = z.object({
  id: uuid,
  kind: z.enum(['products','opening','customers','suppliers','sales_orders','purchase_orders']),
  location: uuid.nullable(),
  csv: z.string().min(1).max(262144),
  mapping: z.record(z.string().max(100), z.string().max(100)),
}).strict();

export async function POST(request: Request) {
  try {
    if (request.headers.get('sec-fetch-site') === 'cross-site') throw new HttpError(403, 'Open Migration Center in your workspace.');
    await requireUser();
    const db = await createClient();
    const feature = await db.rpc('warehouse_upgrade_enabled', { p_feature: 'staged_migration' });
    if (feature.error || feature.data !== true) throw new HttpError(403, 'Staged migration is disabled.');
    const { id, kind, location, csv, mapping } = input.parse(await readBoundedJson(request, 310000));
    if (Buffer.byteLength(csv, 'utf8') > 262144 || Object.keys(mapping).length > 20)
      throw new HttpError(413, 'Choose a CSV file up to 256 KiB.');
    const parsed = parseSetupCsv(csv, kind, mapping, true);
    const errors = parsed.errors.slice(0, 245);
    const { data, error } = await db.rpc('stage_migration_batch', {
      p_id: id, p_kind: kind, p_warehouse: location, p_rows: parsed.rows, p_mapping: mapping, p_errors: errors,
      p_source_hash: createHash('sha256').update(csv).digest('hex'),
    });
    if (error) throw new HttpError(error.code === '42501' ? 403 : 409, 'The migration preview could not be stored. Review the file or start a fresh batch.');
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return routeError(error);
  }
}
