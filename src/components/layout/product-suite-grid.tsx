import Link from 'next/link';
import { StartDemoButton } from '@/components/layout/start-demo-button';
import { ArrowRight } from 'lucide-react';
import { InvexiqsProductLogo } from '@/components/ui/invexiqs-product-logo';
import { SUITE_ADD_ON_STATUS, suiteProducts } from '@/lib/product-suite';
import { suiteMarketing } from '@/lib/suite-marketing';
import { cn } from '@/lib/utils';

export function ProductSuiteGrid({ className, headingLevel = 'h3' }: {
  className?: string;
  headingLevel?: 'h2' | 'h3';
}) {
  const Heading = headingLevel;
  return <div className={cn('grid gap-4 sm:grid-cols-2 lg:grid-cols-3', className)}>
    {suiteProducts.map(product => (
      <article key={product.slug} className="flex min-w-0 flex-col gap-4 rounded-xl border border-brand-border-gray bg-brand-white p-5">
        <div className="space-y-2">
          <Heading className="text-xl"><InvexiqsProductLogo product={product.slug} /></Heading>
          <p className="text-sm font-semibold text-brand-royal-plum">{SUITE_ADD_ON_STATUS}</p>
        </div>
        <p className="flex-1 leading-relaxed text-brand-muted-gray">{suiteMarketing[product.slug].description}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <StartDemoButton product={product.slug} className="brand-cta min-h-11 px-3 py-2 text-sm">Try {product.name} Demo</StartDemoButton>
          <Link href={`/suite/${product.slug}`} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-brand-royal-plum underline underline-offset-4">
            Explore {product.name} <ArrowRight aria-hidden size={14} />
          </Link>
        </div>
      </article>
    ))}
  </div>;
}
