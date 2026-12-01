import { NextResponse } from 'next/server';
import { workspaceLogoUrl } from '@/lib/workspace-logo';
import { createClient } from '@/lib/supabase/server';
import { demoSessionExpiry } from '@/lib/demo-session';

const respond = (data: unknown, status = 200) => NextResponse.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});

export async function GET() {
  try {
    const client = await createClient();
    const { data: { user } } = await client.auth.getUser();
    if (!user) return respond({ error: 'Sign in to your workspace.' }, 401);

    const { data: profile, error } = await client.from('users').select('*')
      .eq('id', user.id).maybeSingle();
    const email = user.email ?? null;
    const demoExpiresAt = demoSessionExpiry(user);
    if (demoExpiresAt && Date.parse(demoExpiresAt) <= Date.now()) {
      return respond({ email, demoExpiresAt, error: 'Your demo session has ended.' }, 403);
    }
    if (error) return respond({ email, error: 'Could not read your workspace profile.' }, 502);
    if (profile && !profile.is_active) return respond({ email, error: 'This account is disabled.' }, 403);
    if (!profile?.tenant_id) return respond({ email, error: 'No workspace is assigned to this account.' }, 404);

    const { data: tenant } = await client.from('tenants').select('name, settings')
      .eq('id', profile.tenant_id).maybeSingle();
    const settings = tenant?.settings;
    return respond({
      email,
      demoExpiresAt,
      academyPractice: Boolean(demoExpiresAt && user.app_metadata?.invexiqs_academy === true),
      user: profile,
      tenant: tenant ? {
        name: tenant.name,
        settings: { enabled_modules: settings?.enabled_modules, preset: settings?.preset, logo_url: workspaceLogoUrl(settings?.logo_url) },
      } : null,
    });
  } catch {
    return respond({ error: 'Could not load your workspace.' }, 502);
  }
}
