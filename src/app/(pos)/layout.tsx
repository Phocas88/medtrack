'use client';

import { AuthProvider, useAuth } from '@/components/providers/auth-provider';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import Link from 'next/link';
import { ArrowLeft, LogOut, User } from 'lucide-react';
import { WorkspaceLogo } from '@/components/ui/workspace-logo';
import { Button } from '@/components/ui/button';
import { DemoWorkspaceBanner } from '@/components/layout/demo-workspace-banner';

function POSShell({ children }: { children: React.ReactNode }) {
  const { user, loading, demoExpiresAt, signOut } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !user) {
      router.replace('/auth/login?redirect=/pos');
    }
  }, [loading, user, router]);

  if (loading || !user) {
    return (
      <div className="flex items-center justify-center h-screen bg-brand-deep-plum text-white">
        <div className="flex flex-col items-center gap-3">
          <WorkspaceLogo product="pos" />
          <span className="text-sm">Loading register...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-background">
      {/* Register top bar */}
      <header className="flex items-center justify-between px-4 py-2 border-b bg-brand-deep-plum text-white shrink-0">
        <div className="flex items-center gap-3">
          {demoExpiresAt && <Link href="/suite-workspace/pos" aria-label="Back to register operations"
            className="inline-grid size-11 shrink-0 place-items-center rounded-lg hover:bg-white/10">
            <ArrowLeft className="size-4" aria-hidden />
          </Link>}
          <WorkspaceLogo product="pos" />
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 text-xs text-brand-lavender">
            <User className="h-3.5 w-3.5" />
            {user.full_name}
          </div>
          {!demoExpiresAt && <Button
            variant="ghost"
            size="sm"
            className="text-brand-lavender hover:text-white h-8 px-2"
            aria-label="Sign out"
            onClick={() => signOut()}
          >
            <LogOut className="h-4 w-4" />
          </Button>}
        </div>
      </header>
      {demoExpiresAt && <DemoWorkspaceBanner />}

      {/* Register content */}
      <main className="flex-1 overflow-hidden">
        {children}
      </main>
    </div>
  );
}

export default function POSLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <POSShell>{children}</POSShell>
    </AuthProvider>
  );
}
