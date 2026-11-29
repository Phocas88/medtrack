import type { Metadata } from 'next';
import Link from 'next/link';
import { Download } from 'lucide-react';
import { PlatformMark } from '@/components/layout/platform-mark';
import { PublicFooter } from '@/components/layout/public-footer';
import { PublicHeader } from '@/components/layout/public-header';
import { installHelp, previewDownloads } from '@/lib/install-platforms';
import { InstallInvexiqs } from './install-invexiqs';

export const metadata: Metadata = {
  title: 'Invexiqs WMS for Windows',
  description: 'Install the Invexiqs WMS web app on Windows or download the prelaunch desktop launcher.',
};

export default function WindowsPage() {
  return (
    <>
      <PublicHeader />
      <main className="mx-auto max-w-5xl space-y-8 px-5 py-12 lg:px-8">
        <div className="space-y-4 rounded-2xl bg-brand-lavender p-6 sm:p-9">
          <h1 className="text-balance text-3xl font-bold tracking-tight text-brand-deep-plum sm:text-4xl">Invexiqs WMS for Windows</h1>
          <p className="max-w-xl text-brand-muted-gray">Open Invexiqs in its own desktop window with quick access to your warehouse workspace and scanner. The installed web app uses your usual sign-in and needs an internet connection.</p>
          <div className="flex flex-wrap items-center gap-4">
            <InstallInvexiqs />
            <Link href="/auth/login" className="inline-flex min-h-11 items-center font-semibold text-brand-royal-plum underline">Sign in</Link>
          </div>
        </div>
        <section className="space-y-3" aria-labelledby="edge-install">
          <h2 id="edge-install" className="text-2xl font-semibold text-brand-deep-plum">Install from Microsoft Edge</h2>
          <ol className="list-decimal space-y-2 pl-5">
            <li>Open this page in Microsoft Edge on Windows.</li>
            <li>Choose the install icon in the address bar, or open <strong>More tools</strong>, then <strong>Apps</strong>, and choose <strong>Install this site as an app</strong>.</li>
            <li>Confirm the install, then use the Windows Start menu or pin Invexiqs to the taskbar.</li>
          </ol>
          <a href={installHelp.windows} className="inline-flex min-h-11 items-center font-semibold text-brand-royal-plum underline">Microsoft Edge installation help</a>
        </section>
        <section className="space-y-3 rounded-xl border border-brand-border-gray p-5" aria-labelledby="windows-download">
          <h2 id="windows-download" className="flex items-center gap-3 text-2xl font-semibold leading-tight text-brand-deep-plum"><PlatformMark platform="windows" /> Windows Launcher Preview</h2>
          <p className="max-w-xl leading-relaxed text-brand-muted-gray">The unsigned preview installer adds Invexiqs WMS to the Start menu on Windows 10 and 11. The launcher opens an Edge app window when Edge is installed and uses your default browser otherwise.</p>
          <div className="flex flex-wrap items-center gap-4">
            <a className="brand-cta min-h-11 px-4 py-2.5" href={previewDownloads.windows} download><Download aria-hidden size={16} /> Download Windows preview (.exe)</a>
            <a className="inline-flex min-h-11 items-center font-semibold text-brand-royal-plum underline" href={previewDownloads.checksums} download>Download checksums</a>
          </div>
        </section>
        <Link href="/install" className="inline-flex min-h-11 items-center font-semibold text-brand-royal-plum underline">View all apps and downloads</Link>
      </main>
      <PublicFooter />
    </>
  );
}
