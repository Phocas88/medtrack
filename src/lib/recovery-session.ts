import type { SupabaseClient } from '@supabase/supabase-js';
import type { RecoveryLink } from '@/lib/password-recovery';

export async function establishRecoverySession(auth: SupabaseClient['auth'], link: RecoveryLink) {
  if (link.kind === 'invalid') return null;
  if (link.kind === 'token') {
    const { data, error } = await auth.verifyOtp({ token_hash: link.tokenHash, type: 'recovery' });
    return error || !data.session ? null : data.user?.id ?? null;
  }
  if (link.kind === 'session') {
    const { data, error } = await auth.setSession({ access_token: link.accessToken, refresh_token: link.refreshToken });
    return error || !data.session ? null : data.user?.id ?? null;
  }

  // createBrowserClient consumes the PKCE code during initialization.
  // Wait for its recovery event before accepting the browser session.
  let recoveredUser: string | undefined;
  const { data: { subscription } } = auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY' && session) recoveredUser = session.user.id;
  });
  try {
    const { data, error } = await auth.getSession();
    if (error || !recoveredUser || data.session?.user.id !== recoveredUser) return null;
    const verified = await auth.getUser();
    return !verified.error && verified.data.user?.id === recoveredUser ? recoveredUser : null;
  } finally {
    subscription.unsubscribe();
  }
}
