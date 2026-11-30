'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, MessageSquare, Sparkles } from 'lucide-react';

const examples = [
  {
    topic: 'Shift briefing',
    question: 'What should my team handle first today?',
    answer: 'Review SO-1046 first. It has gone 53 hours without an update, and a stock shortage is blocking the full order.',
    metrics: [['2', 'Stalled orders'], ['3', 'Aging putaway'], ['2', 'Overdue counts']],
    evidence: [
      ['SO-1046', '53 h since last update'],
      ['Receiving dock', '29 h open · Putaway'],
      ['CC-107', 'Overdue · Pending review'],
    ],
    action: 'Confirm the stock shortage in Shipping, assign the oldest putaway task, and review CC-107.',
  },
  {
    topic: 'Order readiness',
    question: 'What’s blocking shipment for SO-1046?',
    answer: 'SO-1046 needs 24 steel bottles. Only 12 units are available for this order, leaving 12 units to source.',
    metrics: [['24', 'Units needed'], ['12', 'Available'], ['12', 'Units short']],
    evidence: [['SO-1046', '24 units remaining'], ['C-03-01', '12 units available']],
    action: 'Check whether an inbound receipt or replenishment can cover the remaining 12 units.',
  },
  {
    topic: 'Stock and bins',
    question: 'Where can I find SKU BTL-750?',
    answer: 'BTL-750 has 12 lot units on hand. Bin C-03-01 in the North Warehouse records a balance of 12.',
    metrics: [['12', 'Lot units'], ['1', 'Active lot'], ['1', 'Bin balance']],
    evidence: [['C-03-01', 'North Warehouse · 12 units'], ['LOT-B750-01', '12 units · Active lot']],
    action: 'Check the lot and bin balance before assigning the pick.',
  },
] as const;

export function WarehouseAiPreview() {
  const [index, setIndex] = useState(0);
  const example = examples[index];
  return (
    <article aria-label="Sample Warehouse AI answers"
      className="min-w-0 overflow-hidden rounded-2xl border border-brand-lilac/45 bg-brand-white text-brand-deep-plum shadow-xl">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-brand-border-gray px-4 py-3 sm:px-5">
        <p className="flex items-center gap-2 font-semibold"><Sparkles aria-hidden size={17} className="text-brand-royal-plum" /> Warehouse AI briefing</p>
        <p className="text-xs font-medium text-brand-muted-gray">Sample warehouse</p>
      </div>
      <div className="space-y-4 p-4 sm:p-5">
        <div role="group" aria-label="AI examples" className="flex flex-wrap gap-2">
          {examples.map((entry, i) => <button key={entry.topic} type="button" aria-pressed={i === index} onClick={() => setIndex(i)}
            className="min-h-11 rounded-lg border border-brand-control-border px-3 py-1 text-sm font-semibold hover:bg-brand-lavender focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-royal-plum aria-pressed:border-brand-royal-plum aria-pressed:bg-brand-royal-plum aria-pressed:text-white aria-pressed:hover:bg-brand-royal-plum">
            {entry.topic}
          </button>)}
        </div>
        <div aria-live="polite" aria-atomic="true" className="space-y-4">
          <p className="flex items-start gap-2 rounded-lg bg-brand-lavender px-3 py-2.5 text-sm font-semibold">
            <MessageSquare size={16} className="mt-0.5 shrink-0" aria-hidden />{example.question}
          </p>
          <p className="text-sm leading-relaxed sm:text-base">{example.answer}</p>
          <dl className="grid grid-cols-3 gap-1.5 sm:gap-2">
            {example.metrics.map(([value, label]) => (
              <div key={label} className="grid min-w-0 grid-cols-1 content-start gap-1 rounded-lg border border-brand-border-gray bg-brand-warm-cream px-2 py-2.5 text-center sm:px-3">
                <dt className="row-start-2 text-xs font-medium leading-tight text-brand-muted-gray">{label}</dt>
                <dd className="row-start-1 text-xl font-bold leading-none tabular-nums text-brand-royal-plum sm:text-2xl">{value}</dd>
              </div>
            ))}
          </dl>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-muted-gray">Sample records</p>
            <ul className="mt-1 divide-y divide-brand-border-gray text-sm">
              {example.evidence.map(([record, detail]) => <li key={record} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5 [overflow-wrap:anywhere]">
                <span className="font-semibold">{record}</span><span className="text-brand-muted-gray">{detail}</span>
              </li>)}
            </ul>
          </div>
          <p className="border-l-2 border-brand-coral pl-3 text-sm leading-relaxed">
            <strong className="block">Next check</strong>{example.action}
          </p>
        </div>
        <Link href="/demo/sample-order" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-brand-royal-plum underline underline-offset-4">
          Try a sample order <ArrowRight aria-hidden size={16} />
        </Link>
      </div>
    </article>
  );
}
