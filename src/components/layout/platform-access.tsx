import Link from 'next/link';
import { AppWindow, ArrowRight, MonitorSmartphone, Smartphone, TabletSmartphone } from 'lucide-react';

const platforms = [
  { icon: MonitorSmartphone, name: 'Desktop and mobile browsers', description: 'Access your cloud workspace on a computer, tablet, or phone.', href: '/install#web', action: 'Browser access' },
  { icon: AppWindow, name: 'Windows desktop', description: 'Install with Microsoft Edge or download the Windows launcher preview.', href: '/install#windows', action: 'Windows installation' },
  { icon: Smartphone, name: 'Android', description: 'Install with Chrome or download the Android launcher preview.', href: '/install#android', action: 'Android installation' },
  { icon: TabletSmartphone, name: 'iPhone and iPad', description: 'Install the web app from Safari and open it from your Home Screen.', href: '/install#ios', action: 'iOS and iPadOS installation' },
];

export function PlatformAccess() {
  return <section id="platforms" aria-labelledby="platforms-title" className="border-y border-brand-border-gray bg-brand-warm-cream">
    <div className="mx-auto max-w-7xl space-y-7 px-5 py-12 sm:py-16 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-3xl">
          <h2 id="platforms-title" className="text-balance text-3xl font-bold tracking-tight text-brand-deep-plum sm:text-4xl">Warehouse management on desktop and mobile</h2>
          <p className="mt-3 max-w-2xl leading-relaxed text-brand-muted-gray">Invexiqs WMS is cloud-based software. Use the same account and warehouse data at your desk, at the counter, or on the warehouse floor.</p>
        </div>
        <Link href="/install" className="inline-flex min-h-11 items-center gap-2 font-semibold text-brand-royal-plum underline underline-offset-4">Apps and downloads <ArrowRight aria-hidden size={16} /></Link>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {platforms.map(({ icon: Icon, name, description, href, action }) => <li key={name} className="flex min-w-0 flex-col items-start rounded-xl border border-brand-border-gray bg-white p-4 sm:p-5">
          <span className="mb-3 grid size-10 place-items-center rounded-lg bg-brand-lavender text-brand-royal-plum"><Icon aria-hidden size={20} /></span>
          <h3 className="font-semibold text-brand-deep-plum">{name}</h3>
          <p className="mt-2 flex-1 text-sm leading-relaxed text-brand-muted-gray">{description}</p>
          <Link href={href} className="mt-2 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-brand-royal-plum underline underline-offset-4">{action} <ArrowRight aria-hidden size={15} className="shrink-0" /></Link>
        </li>)}
      </ul>
    </div>
  </section>;
}
