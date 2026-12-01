import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { credentialDigest, developerError, developerReply, developerScopes } from '@/lib/developer-api';
import { readBoundedJson } from '@/lib/request-json';
import { requireUser, HttpError } from '@/lib/server-auth';
import { createClient } from '@/lib/supabase/server';
import { uuid } from '@/lib/security';

const input = z.discriminatedUnion('action', [
  z.object({ action:z.literal('issue'),label:z.string().trim().min(1).max(80),scopes:z.array(z.enum(developerScopes)).min(1).max(3),rotate:uuid.optional() }).strict(),
  z.object({ action:z.literal('revoke'), id:uuid }).strict(),
]);

export async function POST(request: Request) {
  try {
    if (request.headers.get('sec-fetch-site')==='cross-site') throw new HttpError(403,'Open Developer API in your workspace.');
    await requireUser(['admin'],true);
    const body = input.parse(await readBoundedJson(request,2048));
    const db = await createClient();
    if (body.action==='revoke') {
      const { data,error } = await db.rpc('revoke_developer_credential',{p_id:body.id});
      if (error) throw new HttpError(403,'Credential management is unavailable.');
      if (!data) throw new HttpError(404,'Credential not found.');
      return developerReply({ data:{ revoked:true } });
    }
    const token = 'ixk_' + randomBytes(32).toString('hex');
    const { data,error } = await db.rpc('issue_developer_credential',{
      p_digest:credentialDigest(token),p_label:body.label,p_scopes:body.scopes,p_rotate:body.rotate??null,
    });
    if (error) throw new HttpError(error.code==='42501'?403:409,'Credential could not be issued or rotated.');
    return developerReply({ data:{ id:data,token } },201);
  } catch (error) { return developerError(error); }
}
