import { randomBytes } from 'node:crypto';
import { after, NextResponse } from 'next/server';
import { demoNoticePath, demoProduct, demoSessionDuration, demoSessionExpiry, demoWorkspacePath } from '@/lib/demo-session';
import { isHarborlineDemoAccount } from '@/lib/harborline-demo';
import { enforceRateLimit } from '@/lib/distributed-rate-limit';
import { HttpError } from '@/lib/server-auth';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { recordTrafficConversion } from '@/lib/site-traffic-server';

const headers = { 'Cache-Control': 'private, no-store' };

async function endDemoWorkspace(userId: string) {
  const { error } = await createServiceClient().rpc('end_demo_workspace', { p_user_id: userId });
  if (error) console.error('Public demo workspace could not be ended', error.code);
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? url.host;
  const protocol = request.headers.get('x-forwarded-proto') ?? url.protocol.slice(0, -1);
  const origin = `${protocol}://${host}`;
  if (request.headers.get('origin') !== origin || request.headers.get('sec-fetch-site') === 'cross-site') {
    return NextResponse.json({ error: 'Open the demo from Invexiqs.' }, { status: 403, headers });
  }
  const go = (path: string) => new NextResponse(null, { status: 303, headers: { ...headers, Location: path } });

  const form = await request.formData().catch(() => null);
  const exiting = form?.get('intent') === 'exit';
  const training = form?.get('intent') === 'training';
  const product = demoProduct(form?.get('product'));
  const destination = demoWorkspacePath(product);

  try {
    const client = await createClient();
    const { data: { user } } = await client.auth.getUser();
    const expiry = demoSessionExpiry(user);
    if (exiting) {
      if (user && expiry) {
        try {
          await endDemoWorkspace(user.id);
        } finally {
          await client.auth.signOut({ scope: 'local' });
        }
      }
      return go('/');
    }
    const harborline = isHarborlineDemoAccount(user?.email);
    if (training) {
      const eligibility = await client.rpc('academy_can_start');
      if (!user || expiry || eligibility.error || eligibility.data !== true) {
        return go('/academy-training?notice=unavailable');
      }
    }
    if (!training && user && !expiry && !harborline && form?.get('switch') !== 'demo') {
      return go(demoNoticePath('signed-in', product));
    }

    const ip = (request.headers.get('x-vercel-forwarded-for') ?? request.headers.get('x-forwarded-for') ?? '')
      .split(',')[0].trim().slice(0, 80) || 'unknown';
    await enforceRateLimit('demo-session-address', ip, 6, 3600);
    await enforceRateLimit('demo-session-total', 'all', 36, 3600);

    const service = createServiceClient();
    const email = `demo-${randomBytes(16).toString('hex')}@public-demo.wms.local`;
    const password = randomBytes(32).toString('base64url') + 'Aa1!';
    const expiresAt = new Date(Date.now() + demoSessionDuration).toISOString();
    const { data, error } = await service.auth.admin.createUser({
      email, password, email_confirm: true, app_metadata: { invexiqs_demo_until: expiresAt, ...(training ? { invexiqs_academy: true } : {}) },
    });
    const demoUser = data.user;
    if (error || !demoUser) throw new HttpError(error?.status ?? 502, 'Could not initialize the demo identity.');

    const provision = () => service.rpc('create_demo_workspace_with_reports', { p_user_id: demoUser.id });
    let workspace = await provision();
    if (workspace.error?.code === '53300') {
      const expired = await service.rpc('purge_expired_demo_workspaces', { p_limit: 12 });
      if (!expired.error && expired.data > 0) workspace = await provision();
    }
    if (workspace.error || !workspace.data) {
      await service.auth.admin.deleteUser(demoUser.id);
      if (training) return go('/academy-training?notice=unavailable');
      if (workspace.error?.code === '53300') return go(demoNoticePath('busy', product));
      throw workspace.error ?? new Error('Demo workspace initialization did not return an ID.');
    }

    if (training && user) {
      const practice = await service.rpc('begin_academy_attempt', { p_member: user.id, p_sandbox_user: demoUser.id });
      if (practice.error || !practice.data) {
        await endDemoWorkspace(demoUser.id);
        return go('/academy-training?notice=unavailable');
      }
    }
    const { error: signInError } = await client.auth.signInWithPassword({ email, password });
    if (signInError) {
      await endDemoWorkspace(demoUser.id);
      throw signInError;
    }
    if (user && expiry) after(() => endDemoWorkspace(user.id));
    if (training) return go('/academy-training');
    const visit = form?.get('traffic_visit');
    after(() => recordTrafficConversion(request, 'demo', product ? `/suite/${product}` : '/demo', typeof visit === 'string' ? visit : null));
    return go(harborline && !product ? '/harborline-demo' : destination);
  } catch (error) {
    if (exiting) return go('/');
    if (training) return go('/academy-training?notice=unavailable');
    if (error instanceof HttpError && error.status === 429) return go(demoNoticePath('busy', product));
    const code = typeof error === 'object' && error && 'code' in error ? error.code : undefined;
    console.error('Public demo session creation failed', code);
    return go(demoNoticePath('unavailable', product));
  }
}
