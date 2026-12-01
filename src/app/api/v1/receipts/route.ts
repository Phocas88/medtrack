import { z } from 'zod';
import { authorizeDeveloper, developerError, developerReply } from '@/lib/developer-api';
import { readBoundedJson } from '@/lib/request-json';
import { uuid } from '@/lib/security';
import { HttpError } from '@/lib/server-auth';

const decimal = z.string().regex(/^\d{1,8}(\.\d{1,4})?$/);
const input = z.object({
  bin_id: uuid.nullable().optional(),
  product_id: uuid,
  lot_number: z.string().trim().min(1).max(100),
  quantity: z.string().regex(/^\d{1,10}(\.\d{1,4})?$/),
  cost_at_receipt: decimal,
  cost_basis: z.enum(['stock','package']).default('stock'),
  package: z.object({ id: uuid, factor: decimal }).strict().optional(),
  expiration_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  supplier_id: uuid.optional(),
  serial_numbers: z.array(z.string().trim().min(1).max(100)).max(500).default([]),
}).strict().refine(row => row.package || (/^\d+$/.test(row.quantity) && Number(row.quantity)>0 && Number(row.quantity)<=2147483647 && row.cost_basis==='stock'));

export async function POST(request: Request) {
  try {
    const { db, digest } = await authorizeDeveloper(request,'inventory:receive');
    const requestId = uuid.parse(request.headers.get('idempotency-key'));
    const { bin_id, ...receipt } = input.parse(await readBoundedJson(request,65536));
    const { data, error } = await db.rpc('developer_post_receipt', {
      p_digest:digest,p_request:requestId,p_receipt:receipt,p_bin:bin_id??null,
    });
    if (error) {
      if (error.code==='23505') throw new HttpError(409,'The request or warehouse reference is already in use.');
      if (error.code==='42501' || error.code==='28000') throw new HttpError(403,'This key is no longer authorized.');
      if (/^(P0001|22\d{3}|2350[234])$/.test(error.code)) throw new HttpError(400,'Review the product, bin, lot, quantities and receiving unit.');
      throw error;
    }
    return developerReply({ data });
  } catch (error) { return developerError(error); }
}
