'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { InvexiqsLogo } from '@/components/ui/invexiqs-logo';
import {
  hasRecoveryQuery, readRecoveryLink, recoveryCompletePath, recoveryDestination, recoveryDestinationCookie,
  recoveryResetPath, recoverySignInPath, type RecoveryDestination,
} from '@/lib/password-recovery';
import { establishRecoverySession } from '@/lib/recovery-session';

const invalidLink = 'This reset link couldn’t be verified. Request a fresh link and open it in the same browser.';

function destinationCookie(value: string, maxAge: number) {
  document.cookie = `${recoveryDestinationCookie}=${value}; Path=/; Max-Age=${maxAge}; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="flex min-h-screen items-center justify-center"><p>Loading...</p></div>}>
      <ResetForm />
    </Suspense>
  );
}

function ResetForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [destination, setDestination] = useState(() => recoveryDestination(searchParams));
  const [showRecovery, setShowRecovery] = useState(false);
  const isCallback = showRecovery || hasRecoveryQuery(searchParams);

  const [email, setEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [changed, setChanged] = useState(false);
  const [recoveredUser, setRecoveredUser] = useState<string | null>(null);
  const attempt = useRef<{ destination: RecoveryDestination; result: Promise<string | null> } | null>(null);
  useEffect(() => {
    if (!attempt.current) {
      const url = new URL(window.location.href);
      const link = readRecoveryLink(url);
      if (!link) return;
      const prefix = recoveryDestinationCookie + '=';
      const remembered = document.cookie.split(';').map(cookie => cookie.trim())
        .find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
      const target = recoveryDestination(url.searchParams, remembered);
      const cleanPath = recoveryResetPath(target, true);
      if (link.kind !== 'code') window.history.replaceState(window.history.state, '', cleanPath);
      const result = link.kind === 'invalid' ? Promise.resolve(null) : establishRecoverySession(createClient().auth, link);
      attempt.current = { destination: target, result: result.catch(() => null) };
    }

    const current = attempt.current;
    setShowRecovery(true);
    setDestination(current.destination);
    let active = true;
    void current.result.then(userId => {
      if (!active) return;
      window.history.replaceState(window.history.state, '', recoveryResetPath(current.destination, true));
      destinationCookie('', 0);
      if (userId) setRecoveredUser(userId);
      else setError(invalidLink);
    });
    return () => { active = false; };
  }, []);


  // Step 1: Request reset link
  const handleRequestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || loading) return;
    setLoading(true);
    setError(null);

    try {
      destinationCookie(destination, 3600);
      const { error: resetErr } = await createClient().auth.resetPasswordForEmail(email, {
        redirectTo: new URL(recoveryResetPath(destination, true), window.location.origin).href,
      });
      if (resetErr) {
        destinationCookie('', 0);
        setError(resetErr.message);
      } else setSent(true);
    } catch {
      destinationCookie('', 0);
      setError('Couldn’t request a reset link. Try again shortly.');
    } finally {
      setLoading(false);
    }
  };

  // Step 2: Set new password (after clicking email link)
  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || !recoveredUser) return;
    if (!newPassword || newPassword.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmation) {
      setError('Passwords must match.');
      return;
    }
    setLoading(true);
    setError(null);

    try {
      const supabase = createClient();
      const { data: { user }, error: currentError } = await supabase.auth.getUser();
      if (currentError || user?.id !== recoveredUser) {
        setRecoveredUser(null);
        setError(invalidLink);
        return;
      }
      const { error: updateErr } = await supabase.auth.updateUser({ password: newPassword });
      if (updateErr) {
        setError(updateErr.message);
        return;
      }
      setChanged(true);
      router.replace(recoveryCompletePath(destination));
      router.refresh();
    } catch {
      setError('Couldn’t change your password. Try again shortly.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex justify-center mb-3"><InvexiqsLogo size="lg" className="justify-center" /></div>

          {sent ? (
            <>
              <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-green-100 text-green-600">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <CardTitle className="text-xl">Check Your Email</CardTitle>
              <CardDescription>
                Open the newest link sent to <strong>{email}</strong> in the browser you used to request it.
              </CardDescription>
            </>
          ) : changed ? (
            <>
              <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-green-100 text-green-600">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <CardTitle className="text-xl">Password Changed</CardTitle>
              <CardDescription>Opening your workspace…</CardDescription>
            </>
          ) : isCallback ? (
            <>
              <CardTitle className="text-xl">Set New Password</CardTitle>
              <CardDescription>{recoveredUser ? 'Enter your new password below.' : error ? 'Request a fresh reset link to continue.' : 'Checking your reset link…'}</CardDescription>
            </>
          ) : (
            <>
              <CardTitle className="text-xl">Reset Password</CardTitle>
              <CardDescription>Enter your email to receive a reset link.</CardDescription>
            </>
          )}
        </CardHeader>

        {!sent && !changed && (
          <form onSubmit={isCallback ? handleSetPassword : handleRequestReset}>
            <CardContent className="space-y-4">
              {error && (
                <div role="alert" className="flex items-center gap-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  {error}
                </div>
              )}

              {isCallback && recoveredUser ? (
                <div className="space-y-2">
                  <Label htmlFor="newPassword">New Password</Label>
                  <Input
                    id="newPassword"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Min 8 characters"
                    required
                    minLength={8}
                  />
                  <Label htmlFor="confirmNewPassword">Confirm New Password</Label>
                  <Input
                    id="confirmNewPassword"
                    type="password"
                    autoComplete="new-password"
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    required
                    minLength={8}
                  />
                </div>
              ) : !isCallback && (
                <div className="space-y-2">
                  <Label htmlFor="email">Email Address</Label>
                  <Input
                    id="email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    required
                  />
                </div>
              )}
            </CardContent>
            <CardFooter className="flex flex-col gap-3">
              {isCallback && error && !recoveredUser ? (
                <a href={recoveryResetPath(destination)} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">
                  Request a new link
                </a>
              ) : (
                <Button type="submit" className="w-full" disabled={loading || (isCallback && !recoveredUser)}>
                  {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {isCallback ? 'Set New Password' : 'Send Reset Link'}
                </Button>
              )}
            </CardFooter>
          </form>
        )}

        <CardFooter className="justify-center">
          <Link href={recoverySignInPath(destination)} className="text-sm text-primary hover:underline">
            Back to Sign In
          </Link>
        </CardFooter>
      </Card>
    </div>
  );
}
