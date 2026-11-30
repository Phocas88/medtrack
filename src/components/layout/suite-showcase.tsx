'use client';

import Link from 'next/link';
import * as Tabs from '@radix-ui/react-tabs';
import { ArrowRight, ChartNoAxesCombined, Check, ClipboardList, Factory, ScanBarcode, Store, Truck } from 'lucide-react';
import { InvexiqsProductLogo } from '@/components/ui/invexiqs-product-logo';
import { StartDemoButton } from './start-demo-button';
import { suiteMarketing } from '@/lib/suite-marketing';
import { suiteProducts, type SuiteProductId } from '@/lib/product-suite';

const icons = {
  purchasing: ClipboardList,
  analytics: ChartNoAxesCombined,
  commerce: Store,
  pos: ScanBarcode,
  shipping: Truck,
  manufacturing: Factory,
};

export function SuiteShowcase() {
  return (
    <Tabs.Root defaultValue="purchasing" className="min-w-0 space-y-3 sm:space-y-4">
      <Tabs.List aria-label="Invexiqs products" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {suiteProducts.map(({ slug, name }) => {
          const Icon = icons[slug];
          return (
            <Tabs.Trigger key={slug} value={slug}
              className="group flex min-h-12 min-w-0 items-center gap-2 rounded-xl border border-brand-border-gray bg-white px-2.5 py-2 text-left text-sm font-semibold text-brand-deep-plum transition-colors hover:border-brand-royal-plum focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-royal-plum data-[state=active]:border-brand-deep-plum data-[state=active]:bg-brand-deep-plum data-[state=active]:text-white max-[379px]:gap-1.5 max-[379px]:px-2 max-[379px]:text-xs sm:px-3">
              <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-brand-lavender text-brand-royal-plum group-data-[state=active]:bg-white/10 group-data-[state=active]:text-brand-lilac max-[379px]:size-6">
                <Icon aria-hidden size={16} />
              </span>
              {name}
            </Tabs.Trigger>
          );
        })}
      </Tabs.List>
      {suiteProducts.map(({ slug, name }) => {
        const story = suiteMarketing[slug];
        return (
          <Tabs.Content key={slug} value={slug} className="rounded-[1.5rem] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-royal-plum">
            <article className="grid min-w-0 overflow-hidden rounded-[1.5rem] border border-brand-royal-plum/30 bg-brand-deep-plum text-white shadow-[0_20px_56px_-28px_rgba(45,24,62,0.55)] lg:grid-cols-[minmax(0,.86fr)_minmax(0,1.14fr)] lg:grid-rows-[auto_1fr] lg:[grid-template-areas:'intro_example'_'details_example']">
              <div className="space-y-4 px-5 pb-5 pt-6 sm:px-8 sm:pt-8 lg:[grid-area:intro]">
                <InvexiqsProductLogo product={slug} className="text-base text-brand-lavender" />
                <h3 className="text-balance text-2xl font-bold leading-[1.1] tracking-tight sm:text-[2rem]">{story.headline}</h3>
                <p className="max-w-md text-sm leading-relaxed text-brand-lavender sm:text-base">{story.description}</p>
              </div>
              <div className="flex min-w-0 items-center border-y border-white/10 bg-[#21102f] bg-[radial-gradient(ellipse_at_10%_100%,#633681_0%,transparent_65%),radial-gradient(ellipse_at_100%_0%,#472564_0%,transparent_65%)] px-3 py-4 sm:px-6 sm:py-7 lg:border-y-0 lg:border-l lg:[grid-area:example] xl:p-8">
                <SuiteExample product={slug} />
              </div>
              <div className="space-y-5 px-5 pb-6 pt-5 sm:px-8 sm:pb-8 lg:pt-1 lg:[grid-area:details]">
                <ul className="space-y-2.5 text-sm leading-relaxed text-brand-lavender">
                  {story.features.map(feature => <li key={feature} className="flex items-start gap-2.5">
                    <Check aria-hidden size={16} className="mt-0.5 shrink-0 text-brand-lilac" />{feature}
                  </li>)}
                </ul>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <StartDemoButton product={slug} className="brand-cta min-h-11 px-4 py-2.5 text-sm focus-visible:outline-white">
                    Try {name} Demo <ArrowRight aria-hidden size={16} />
                  </StartDemoButton>
                  <Link href={'/suite/' + slug} className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">Explore {name}</Link>
                </div>
              </div>
            </article>
          </Tabs.Content>
        );
      })}
    </Tabs.Root>
  );
}

export function SuiteExample({ product }: { product: SuiteProductId }) {
  const example = suiteMarketing[product].example;
  const Icon = icons[product];
  return (
    <figure className="w-full min-w-0 overflow-hidden rounded-xl border border-brand-border-gray bg-white text-brand-deep-plum shadow-[0_18px_36px_-18px_rgba(15,4,26,0.55)]">
      <figcaption className="flex items-center gap-2 border-b border-brand-border-gray px-3.5 py-3 text-xs font-semibold text-brand-royal-plum sm:px-5">
        <Icon aria-hidden size={16} /> Example workflow
        <span className="ml-auto font-normal text-brand-muted-gray">Sample data</span>
      </figcaption>
      <div className="space-y-4 p-3.5 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="min-w-0">
            <p className="text-lg font-bold leading-tight tracking-tight sm:text-xl">{example.title}</p>
            <p className="mt-1 text-xs leading-relaxed text-brand-muted-gray sm:text-sm">{example.reference}</p>
          </div>
          <span className="rounded-full bg-brand-warm-cream px-2.5 py-1 text-xs font-semibold text-brand-coral-text">{example.status}</span>
        </div>
        <dl className="grid grid-cols-3 gap-1.5 sm:gap-2">
          {example.metrics.map(([label, value]) => (
            <div key={label} className="min-w-0 rounded-lg bg-brand-lavender px-2 py-2.5 sm:px-3">
              <dt className="break-words text-xs leading-tight text-brand-muted-gray">{label}</dt>
              <dd className="mt-1 break-words text-sm font-bold leading-tight tabular-nums sm:text-lg">{value}</dd>
            </div>
          ))}
        </dl>
        <dl className="divide-y divide-brand-border-gray rounded-lg border border-brand-border-gray">
          {example.rows.map(([name, detail, value]) => (
            <div key={name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-2.5 sm:px-3.5">
              <dt className="min-w-0 text-sm font-semibold leading-snug">
                {name}
                <span className="mt-0.5 block text-xs font-normal text-brand-muted-gray">{detail}</span>
              </dt>
              <dd className="text-right text-xs font-bold tabular-nums text-brand-royal-plum sm:text-sm">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="border-l-2 border-brand-coral pl-3 text-xs leading-relaxed text-brand-muted-gray sm:text-sm">{example.outcome}</p>
      </div>
    </figure>
  );
}
