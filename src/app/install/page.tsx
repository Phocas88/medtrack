import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, Download } from 'lucide-react';
import { PlatformMark } from '@/components/layout/platform-mark';
import { PublicFooter } from '@/components/layout/public-footer';
import { PublicHeader } from '@/components/layout/public-header';
import { installHelp, previewDownloads } from '@/lib/install-platforms';
import { InstallInvexiqs } from '../windows/install-invexiqs';

export const metadata: Metadata = {
  title: 'Invexiqs WMS Apps and Downloads',
  description: 'Use Invexiqs WMS in your browser or install the web app on Windows, Android, iPhone, and iPad.',
  alternates: { canonical: '/install' },
};

const helpLink = 'inline-flex min-h-11 items-center font-semibold text-brand-royal-plum underline underline-offset-4';
const card = 'min-w-0 scroll-mt-5 space-y-3 rounded-xl border border-brand-border-gray bg-white p-5 sm:p-6';
const steps = 'ml-5 list-decimal space-y-2 leading-relaxed text-brand-muted-gray';
const platformTitle = 'flex items-center gap-3 text-2xl font-bold leading-tight text-brand-deep-plum';

export default function InstallPage() {
  return <div className="min-h-screen bg-white text-brand-charcoal">
    <PublicHeader />
    <main className="mx-auto max-w-6xl space-y-6 px-5 py-10 sm:py-14 lg:px-8">
      <header className="space-y-4 rounded-2xl bg-brand-lavender p-5 sm:p-9">
        <h1 className="text-balance text-3xl font-bold tracking-tight text-brand-deep-plum sm:text-5xl">Invexiqs WMS Apps and Downloads</h1>
        <p className="max-w-2xl leading-relaxed text-brand-muted-gray">Access the same cloud warehouse workspace from your computer, phone, or tablet. Install Invexiqs for quick access from your desktop or Home Screen. An internet connection is required.</p>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Link href="/dashboard" className="brand-cta min-h-11 px-4 py-2.5">Open Invexiqs WMS <ArrowRight aria-hidden size={17} /></Link>
          <InstallInvexiqs />
        </div>
      </header>
      <nav aria-label="Installation platforms" className="flex flex-wrap gap-2 text-sm">
        {[["Browser", "web"], ["Windows", "windows"], ["Android", "android"], ["iPhone and iPad", "ios"]].map(([name, id]) =>
          <a key={id} className="inline-flex min-h-11 items-center rounded-lg border border-brand-border-gray px-3 font-semibold text-brand-royal-plum hover:bg-brand-lavender" href={'#' + id}>{name}</a>)}
      </nav>
      <div className="grid gap-4 md:grid-cols-2">
        <section id="web" className={card} aria-labelledby="web-title">
          <h2 id="web-title" className={platformTitle}><PlatformMark platform="web" /> Web Application</h2>
          <p className="leading-relaxed text-brand-muted-gray">Sign in on a desktop or mobile browser to manage inventory, receive stock, review orders, and access the tools available to your role.</p>
          <Link href="/auth/login" className={helpLink}>Sign in to Invexiqs WMS</Link>
        </section>
        <section id="windows" className={card} aria-labelledby="windows-title">
          <h2 id="windows-title" className={platformTitle}><PlatformMark platform="windows" /> Invexiqs WMS for Windows</h2>
          <p className="leading-relaxed text-brand-muted-gray">Install the web app in Microsoft Edge for its own window and access from Start or the taskbar.</p>
          <ol className={steps}>
            <li>Open this page in Microsoft Edge.</li>
            <li>In the Edge menu, open <strong>More tools</strong>, then <strong>Apps</strong>, and choose <strong>Install this site as an app</strong>.</li>
          </ol>
          <p className="text-sm leading-relaxed text-brand-muted-gray">The unsigned launcher preview opens Invexiqs on Windows 10 and 11. Microsoft Edge installation is available above.</p>
          <a className="brand-cta min-h-11 px-4 py-2.5 text-sm" href={previewDownloads.windows} download><Download aria-hidden size={16} /> Download Windows preview (.exe)</a>
          <div><Link href="/windows" className={helpLink}>Windows desktop installation</Link></div>
        </section>
        <section id="android" className={card} aria-labelledby="android-title">
          <h2 id="android-title" className={platformTitle}><PlatformMark platform="android" /> Invexiqs WMS for Android</h2>
          <p className="leading-relaxed text-brand-muted-gray">Install the web app from Chrome to open your warehouse workspace from your Home Screen.</p>
          <ol className={steps}>
            <li>Open this page in Chrome.</li>
            <li>Use <strong>Install Invexiqs WMS</strong> when shown. From Chrome’s menu, choose <strong>Install and create shortcut</strong> or <strong>Add to Home screen</strong>, then <strong>Install</strong>.</li>
            <li>Open Invexiqs WMS from your Home Screen and sign in.</li>
          </ol>
          <p className="text-sm leading-relaxed text-brand-muted-gray">If you installed <strong>Invexiqs WMS Preview</strong>, uninstall that launcher before installing the web app.</p>
          <div><a href={installHelp.android} className={helpLink}>Chrome installation help</a></div>
        </section>
        <section id="ios" className={card} aria-labelledby="ios-title">
          <h2 id="ios-title" className={platformTitle}><PlatformMark platform="ios" /> Invexiqs WMS for iPhone and iPad</h2>
          <ol className={steps}>
            <li>Open this page in Safari.</li>
            <li>Tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>. On iPad, you may need to tap <strong>More</strong> first.</li>
            <li>Turn on <strong>Open as Web App</strong> when shown and tap <strong>Add</strong>. Open Invexiqs WMS from your Home Screen.</li>
          </ol>
          <div className="flex flex-wrap gap-x-5">
            <a href={installHelp.ios} className={helpLink}>iPhone installation help</a>
            <a href={installHelp.ipad} className={helpLink}>iPad installation help</a>
          </div>
        </section>
      </div>
      <p className="text-sm text-brand-muted-gray">Check the Windows launcher preview against its published SHA-256 checksum. <a href={previewDownloads.checksums} download className="font-semibold text-brand-royal-plum underline underline-offset-4">Download checksum</a></p>
    </main>
    <PublicFooter />
  </div>;
}
