import Link from 'next/link';
import { PublicHelp } from './public-help';
import { SiteTrafficSettingsButton } from './site-traffic-tracker';

const groups = [
  ['Product', [['Invexiqs Product Suite', '/suite'], ['Warehouse features', '/#features'], ['Warehouse AI', '/#warehouse-ai'], ['Who it’s for', '/#solutions']]],
  ['Get Started', [['Compare plans', '/#pricing'], ['Live demo', '/demo'], ['Create a prelaunch account', '/auth/signup'], ['Request a pilot', '/#contact']]],
  ['Resources', [['Integration Directory', '/integrations-directory'], ['Warehouse Academy', '/academy'], ['Warehouse Guide', '/guide'], ['Warehouse Automation', '/academy#automation'], ['Apps and downloads', '/install'], ['Support', '/support']]],
  ['Free Tools', [['Barcode and Bin Labels', '/tools#barcode'], ['SKU Generator', '/tools#sku'], ['Purchase Order Generator', '/tools#purchase-order'], ['Reorder Point Calculator', '/tools#reorder'], ['CSV Import Templates', '/tools#templates']]],
] as const;

export function PublicFooter() {
  return <footer className="bg-brand-deep-plum text-brand-white">
    <div className="mx-auto max-w-7xl space-y-8 px-5 pb-24 pt-10 lg:px-8">
      <nav aria-label="Footer navigation" className="grid grid-cols-2 gap-6 md:grid-cols-4">
        {groups.map(([label, links]) => <section key={label}>
          <h2 className="font-semibold">{label}</h2>
          <ul className="mt-3 space-y-2 text-sm text-brand-lavender">
            {links.map(([text, href]) => <li key={href}><Link className="hover:underline" href={href}>{text}</Link></li>)}
          </ul>
        </section>)}
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-brand-lilac/50 pt-5 text-sm">
        <p>© {new Date().getFullYear()} Invexiqs WMS</p>
        <div className="flex flex-wrap items-center gap-4">
          <Link href="/legal/privacy" className="hover:underline">Privacy Policy</Link>
          <Link href="/legal/terms" className="hover:underline">Terms of Service</Link>
          {process.env.VERCEL_ENV === 'production' && <SiteTrafficSettingsButton />}
          <PublicHelp />
        </div>
      </div>
    </div>
  </footer>;
}
