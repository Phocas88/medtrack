import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PublicFooter } from '@/components/layout/public-footer';
import { StartDemoButton } from '@/components/layout/start-demo-button';
import { Play } from 'lucide-react';
import { PublicHeader } from '@/components/layout/public-header';
import { SuiteExample } from '@/components/layout/suite-showcase';
import { InvexiqsProductLogo } from '@/components/ui/invexiqs-product-logo';
import { getSuiteProduct, SUITE_ADD_ON_STATUS, suiteProducts } from '@/lib/product-suite';
import { suiteMarketing } from '@/lib/suite-marketing';

type Props = { params: Promise<{ product: string }> };

export function generateStaticParams() {
  return suiteProducts.map(product => ({ product: product.slug }));
}

export async function generateMetadata({ params }: Props) {
  const product = getSuiteProduct((await params).product);
  return product ? { title: `Invexiqs ${product.name}`, description: suiteMarketing[product.slug].description } : {};
}

export default async function SuiteProductPage({ params }: Props) {
  const product = getSuiteProduct((await params).product);
  if (!product) notFound();
  const story = suiteMarketing[product.slug];
  return <><PublicHeader /><main className="mx-auto max-w-5xl space-y-8 px-5 py-12">
    <Link href="/suite" className="font-semibold text-brand-royal-plum underline">All Invexiqs Products</Link>
    <section className="grid gap-6 rounded-2xl bg-brand-lavender p-5 lg:grid-cols-[minmax(0,.84fr)_minmax(0,1.16fr)] lg:items-center lg:p-8">
      <div className="space-y-3.5">
        <h1 className="text-2xl sm:text-3xl"><InvexiqsProductLogo product={product.slug} /></h1>
        <p className="text-sm font-semibold text-brand-royal-plum">{SUITE_ADD_ON_STATUS} for launch</p>
        <p className="text-balance text-2xl font-bold leading-tight tracking-tight text-brand-deep-plum">{story.headline}</p>
        <p className="max-w-lg leading-relaxed text-brand-muted-gray">{story.description}</p>
        <div className="flex flex-wrap items-center gap-4 pt-2">
          <StartDemoButton product={product.slug} className="brand-cta min-h-11 gap-2 px-4 py-2">
            <Play aria-hidden size={16} /> Explore {product.name} Demo
          </StartDemoButton>
          <Link href="/auth/signup" className="font-semibold text-brand-royal-plum underline">Create a prelaunch account</Link>
          <Link href="/#contact" className="font-semibold text-brand-royal-plum underline">Ask about {product.name}</Link>
        </div>
        <p className="text-sm text-brand-muted-gray">Sample warehouse data. No signup required.</p>
      </div>
      <SuiteExample product={product.slug} />
    </section>
    <div className="grid gap-4 md:grid-cols-2">
      <section className="space-y-3 rounded-xl border p-5">
        <h2 className="text-xl font-semibold">Available in Invexiqs WMS</h2>
        <ul className="list-inside list-disc space-y-2">{product.included.map(feature => <li key={feature}>{feature}</li>)}</ul>
      </section>
      <section className="space-y-3 rounded-xl border p-5">
        <h2 className="text-xl font-semibold">Add-on Features</h2>
        <ul className="list-inside list-disc space-y-2">{story.features.map(feature => <li key={feature}>{feature}</li>)}</ul>
      </section>
    </div>
  </main><PublicFooter /></>;
}
