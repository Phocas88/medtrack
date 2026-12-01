import 'server-only';
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { enforceRateLimit } from '@/lib/distributed-rate-limit';
import { uuid } from '@/lib/security';
import { HttpError } from '@/lib/server-auth';
import { createServiceClient } from '@/lib/supabase/service';

export const developerScopes = ['inventory:read','inventory:receive','events:read'] as const;
type Scope = typeof developerScopes[number];

export function credentialDigest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export async function authorizeDeveloper(request: Request, scope: Scope) {
  const token = request.headers.get('authorization')?.match(/^Bearer (ixk_[a-f0-9]{64})$/i)?.[1];
  if (!token) throw new HttpError(401, 'A valid bearer token is required.');
  const digest = credentialDigest(token);
  const db = createServiceClient();
  const { data, error } = await db.rpc('developer_credential_access', { p_digest: digest });
  if (error) throw error;
  if (!data?.id) throw new HttpError(401, 'The key is invalid, expired, or revoked.');
  await enforceRateLimit('developer-api-v1', data.id, 60, 60);
  if (!(data.scopes as string[]).includes(scope)) throw new HttpError(403, 'The key does not allow this operation.');
  return { db, digest };
}

export function developerReply(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export function developerError(error: unknown) {
  if (error instanceof HttpError) {
    const code = { 401:'invalid_credential',403:'forbidden',409:'conflict',413:'body_too_large',415:'invalid_content_type',429:'rate_limited' }[error.status] ?? 'invalid_request';
    return developerReply({ error: { code, message: error.message } }, error.status);
  }
  if (error instanceof z.ZodError) return developerReply({ error: { code:'invalid_request',message:'Review the request fields.' } }, 400);
  console.error('Developer API request failed');
  return developerReply({ error: { code:'server_error',message:'Try the request again.' } }, 500);
}

export function readDeveloperPage(request: Request) {
  const query = new URL(request.url).searchParams;
  return {
    cursor: query.has('cursor') ? uuid.parse(query.get('cursor')) : null,
    limit: z.coerce.number().int().min(1).max(100).parse(query.get('limit') ?? '30'),
  };
}

export async function getDeveloperPage(request: Request, kind: 'inventory' | 'events') {
  try {
    const { cursor, limit } = readDeveloperPage(request);
    const { db, digest } = await authorizeDeveloper(request, kind === 'inventory' ? 'inventory:read' : 'events:read');
    const { data, error } = kind === 'inventory'
      ? await db.rpc('developer_list_inventory', { p_digest: digest, p_after: cursor, p_limit: limit })
      : await db.rpc('developer_list_events', { p_digest: digest, p_before: cursor, p_limit: limit });
    if (error) {
      if (error.code === '42501' || error.code === '28000') throw new HttpError(403, 'This key is no longer authorized.');
      if (error.code === 'P0001') throw new HttpError(400, 'The page cursor is invalid.');
      throw error;
    }
    const rows = data as {id:string}[];
    return developerReply({ data: rows.slice(0,limit), next_cursor: rows.length>limit ? rows[limit-1].id : null });
  } catch (error) { return developerError(error); }
}
