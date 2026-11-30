import RoleWalkthroughs from "./role-walkthroughs";
import Link from "next/link";
import { InvexiqsNavigationLogo } from "@/components/ui/invexiqs-logo";
import { StartDemoButton } from "@/components/layout/start-demo-button";
import { ExitToMainPage } from "@/components/layout/demo-workspace-banner";
import { demoProduct } from "@/lib/demo-session";
import { getSuiteProduct } from "@/lib/product-suite";

export default async function DemoPage({ searchParams }: { searchParams: Promise<{ notice?: string; product?: string }> }) {
  const { notice, product: requestedProduct } = await searchParams;
  const product = demoProduct(requestedProduct);
  const name = product && getSuiteProduct(product)?.name;
  const signedIn = notice === "signed-in";
  const harborline = notice === "harborline";
  return (
    <div className="workspace-theme min-h-screen">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b bg-card px-4 py-3 sm:px-6">
        <Link href="/" aria-label="Invexiqs home">
          <InvexiqsNavigationLogo />
        </Link>
        <ExitToMainPage />
      </header>
      <main className="mx-auto max-w-3xl space-y-8 px-6 py-16">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Product preview
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-heading">
            {name ? `Try Invexiqs ${name}` : harborline ? 'Start a Harborline demo' : 'See Invexiqs in action'}
          </h1>
          <p className="mt-4 leading-relaxed text-muted-foreground">
            Open a fresh sample warehouse with orders, inventory, and all six Invexiqs add-ons for up to two hours. Each new demo starts with the original sample data.
          </p>
        </div>
        {signedIn && <p role="status" className="rounded-lg border bg-muted/50 p-3 text-sm">You’re signed in. Switching to a demo will open a sample workspace in this browser.</p>}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <StartDemoButton className="brand-cta min-h-11 px-5 py-3 text-sm" switchWorkspace={signedIn} product={product}>
            {signedIn ? "Switch to a demo workspace" : "Explore Live Demo"}
          </StartDemoButton>
          {signedIn && <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Return to my workspace</Link>}
          <Link href="/demo/sample-order" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Try a sample order</Link>
        </div>
        {notice === "busy" && <p role="alert" className="rounded-lg border bg-muted/50 p-3 text-sm">Demo sessions are busy. Try again shortly.</p>}
        {notice === "expired" && <p role="status" className="rounded-lg border bg-muted/50 p-3 text-sm">Your demo session ended. Start a fresh warehouse to keep exploring.</p>}
        {notice === "unavailable" && <p role="alert" className="rounded-lg border bg-muted/50 p-3 text-sm">The warehouse demo could not open. Try again or explore a sample order.</p>}
        <RoleWalkthroughs />
        <section className="space-y-3 border-t pt-6">
          <h2 className="font-semibold">Guided Harborline demo</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Walk through sample warehouse operations and all six Invexiqs add-ons with a presenter.
          </p>
          <Link href="/#contact" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">
            Request a Harborline walkthrough
          </Link>
        </section>
        <section className="space-y-3 border-t pt-6">
          <h2 className="font-semibold">Try your own warehouse</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Register now for warehouse access when Invexiqs launches in June 2027.
          </p>
          <Link
            href="/auth/signup"
            className="inline-block text-sm text-primary underline"
          >
            Create a prelaunch account
          </Link>
        </section>
        <p className="border-t pt-5 text-xs leading-relaxed text-muted-foreground">
          Warehouse activity stays in your demo. Billing, carrier accounts, and other connected services are available in a configured workspace.
        </p>
        <Link href="/support" className="inline-block text-sm underline">
          Contact support
        </Link>
      </main>
    </div>
  );
}
