"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  WorkspaceNavigation,
  MobileSidebar,
} from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { AuthProvider, useAuth } from "@/components/providers/auth-provider";
import Link from "next/link";
import { unavailableWorkflow } from "@/lib/release-scope";
import { createClient } from "@/lib/supabase/client";

function OnboardingGate({ children }: { children: React.ReactNode }) {
  const { tenantId, loading, accountEmail, demoExpiresAt, signOut } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (loading || !tenantId) return;
    if (pathname.startsWith("/onboarding")) {
      setChecked(true);
      return;
    }

    const supabase = createClient();
    supabase
      .from("tenants")
      .select("settings")
      .eq("id", tenantId)
      .single()
      .then(({ data, error }) => {
        if (error) {
          setChecked(true);
          return;
        }
        const settings = (data?.settings as Record<string, unknown>) || {};
        if (!settings.onboarding_completed) {
          router.replace("/onboarding");
        } else {
          setChecked(true);
        }
      });
  }, [tenantId, loading, pathname, router]);

  if (!loading && demoExpiresAt && !tenantId)
    return (
      <div className="space-y-4 p-8">
        <h1>Your demo session has ended</h1>
        <Link className="text-primary underline" href="/demo?notice=expired">Start a new demo</Link>
      </div>
    );

  if (!loading && !tenantId)
    return (
      <div className="p-8 space-y-4">
        <h1>Account setup needs attention</h1>
        <p>
          Your warehouse profile is unavailable. Sign out and contact support if
          this continues.
        </p>
        {accountEmail && <p>Signed in as {accountEmail}</p>}
        <button type="button" className="underline" onClick={() => void signOut()}>Switch account</button>
        <Link className="ml-4 underline" href="/support">Contact support</Link>
      </div>
    );

  if (!checked && !pathname.startsWith("/onboarding")) {
    return <p role="status" className="p-4">Loading your warehouse workspace…</p>;
  }

  return <>{children}</>;
}

function DemoWorkspaceBanner() {
  const { demoExpiresAt, signOut } = useAuth();
  if (!demoExpiresAt) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 border-b bg-primary/5 px-4 text-xs sm:px-6">
      <p className="py-2 font-semibold text-heading">Demo workspace <span className="font-normal text-muted-foreground">· Sample data</span></p>
      <div className="flex flex-wrap items-center gap-x-4">
        <Link className="inline-flex min-h-11 items-center font-semibold text-primary underline" href="/harborline-demo">Sample workflows</Link>
        <button className="min-h-11 font-semibold text-primary underline" type="button" onClick={() => void signOut()}>Exit demo</button>
      </div>
    </div>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = usePathname();
  const unavailable = unavailableWorkflow(pathname);

  useEffect(() => setMobileOpen(false), [pathname]);

  return (
    <AuthProvider>
      <OnboardingGate>
        <div className="workspace-theme flex h-dvh flex-col overflow-hidden">
          {/* Desktop sidebar */}
          <WorkspaceNavigation />

          {/* Mobile sidebar */}
          <MobileSidebar open={mobileOpen} onOpenChange={setMobileOpen} />

          {/* Main content area */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <Header onMenuClick={() => setMobileOpen(true)} />
            <DemoWorkspaceBanner />
            <main
              id="main-content"
              className="flex-1 overflow-y-auto p-4 md:p-6"
            >
              <div className="mx-auto w-full max-w-[1600px]">
                {unavailable ? (
                  <section className="max-w-xl space-y-4 border bg-card p-6">
                    <h1 className="text-xl font-semibold">
                      {unavailable.title}
                    </h1>
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      {unavailable.message}
                    </p>
                    <Link
                      href="/dashboard"
                      className="inline-block text-sm text-primary underline"
                    >
                      Open warehouse operations
                    </Link>
                  </section>
                ) : (
                  children
                )}
              </div>
            </main>
          </div>
        </div>
      </OnboardingGate>
    </AuthProvider>
  );
}
