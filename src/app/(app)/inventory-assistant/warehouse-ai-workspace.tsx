'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight, ClipboardList, Clock, Copy, LockKeyhole, PackageSearch,
  RefreshCw, Send, Sparkles, Truck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { WarehouseAnswer, WarehouseBrief } from '@/lib/warehouse-ai';
import type { WarehouseQueue } from '@/lib/warehouse-priorities';

const endpoint = '/api/inventory-assistant';
const queueQuestions: Record<WarehouseQueue['id'], string> = {
  orders: 'Which orders are stalled?',
  receipts: 'Which receipts are overdue?',
  putaway: 'Which putaway tasks are aging?',
  counts: 'Which cycle counts are overdue?',
  lowStock: 'Which SKUs are below reorder level?',
  expiry: 'Which lots are expiring?',
};

function checkedTime(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function QueueRecords({ queue }: { queue: WarehouseQueue }) {
  return (
    <div className="min-w-0 space-y-2">
      {queue.records.length ? (
        <ul className="divide-y rounded-lg border bg-background">
          {queue.records.map(record => (
            <li key={record.id} className="flex items-start justify-between gap-3 px-3 py-2.5 text-sm">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="font-medium text-heading">{record.label}</p>
                <p className="mt-0.5 text-muted-foreground">{record.detail}</p>
              </div>
              {record.href && (
                <Link href={record.href} aria-label={`Open ${record.label}`}
                  className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-primary hover:bg-primary/10">
                  <ArrowUpRight aria-hidden size={17} />
                </Link>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted-foreground">No matching records.</p>}
      <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
        {queue.count > queue.records.length && <span className="text-muted-foreground">Showing {queue.records.length} of {queue.count}</span>}
        <Link href={queue.href} className="inline-flex min-h-11 items-center gap-1 font-medium text-primary underline underline-offset-4">
          Open queue <ArrowUpRight aria-hidden size={14} />
        </Link>
      </div>
    </div>
  );
}

function LiveQueues({ brief, loading, error, refresh, ask, busy }: {
  brief: WarehouseBrief | null; loading: boolean; error: string; refresh: () => void;
  ask: (question: string) => void; busy: boolean;
}) {
  const [selected, setSelected] = useState<WarehouseQueue['id'] | null>(null);
  const active = brief?.queues.find(queue => queue.id === selected)
    ?? brief?.queues.find(queue => queue.count > 0) ?? brief?.queues[0];
  return (
    <aside aria-labelledby="live-queue-heading" className="min-w-0 rounded-xl border bg-card p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="live-queue-heading" className="text-lg font-semibold text-heading">Live shift queues</h2>
          {brief && <p className="mt-1 text-xs text-muted-foreground">
            Last checked <time dateTime={brief.checkedAt}>{checkedTime(brief.checkedAt)}</time>
          </p>}
        </div>
        <Button variant="outline" size="icon" onClick={refresh} disabled={loading} aria-label="Refresh live queues">
          <RefreshCw aria-hidden size={16} className={loading ? 'animate-spin motion-reduce:animate-none' : undefined} />
        </Button>
      </div>
      {loading && !brief && <p className="mt-4 text-sm text-muted-foreground" role="status">Checking warehouse records…</p>}
      {error && <p className="mt-4 text-sm text-destructive" role="alert">{error}{brief && ' Showing the last successful check.'}</p>}
      {brief && active && <>
        <div role="group" aria-label="Warehouse queues" className="mt-4 grid grid-cols-2 gap-2">
          {brief.queues.map(queue => (
            <button type="button" key={queue.id} aria-pressed={active.id === queue.id} onClick={() => setSelected(queue.id)}
              className="flex min-h-[5.25rem] min-w-0 flex-col items-start justify-center gap-1 rounded-lg border bg-background px-3 py-2 text-left text-muted-foreground hover:border-primary/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary aria-pressed:border-primary/60 aria-pressed:bg-primary/10">
              <span className="text-xl font-semibold leading-none tabular-nums text-heading">{queue.count}</span>
              <span className="break-words text-xs font-medium">{queue.label}</span>
            </button>
          ))}
        </div>
        <div className="mt-5 space-y-2">
          <h3 className="font-semibold text-heading">{active.label}</h3>
          <QueueRecords queue={active} />
          {active.count > 0 && <Button variant="outline" className="min-h-11 w-full" disabled={busy}
            onClick={() => ask(queueQuestions[active.id])}><Sparkles aria-hidden size={16} /> Analyze this queue</Button>}
        </div>
      </>}
    </aside>
  );
}

function OrderEvidence({ order }: { order: NonNullable<WarehouseAnswer['order']> }) {
  const hasShortage = order.lines.some(line => line.shortage > 0);
  return (
    <div className="space-y-3">
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <span>Status <strong className="capitalize text-heading">{order.status?.replaceAll('_', ' ') ?? 'Unknown'}</strong></span>
        {order.hoursSinceUpdate !== null && <span>{order.hoursSinceUpdate} h since last update</span>}
      </p>
      {order.lines.length > 0 && <ul className="grid gap-2">
        {order.lines.map(line => (
          <li key={line.productId} className="min-w-0 space-y-2 rounded-lg border bg-background p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <strong className="text-heading [overflow-wrap:anywhere]">{line.sku}</strong>
              <span className={line.shortage ? 'text-sm font-semibold text-destructive' : 'text-sm font-medium text-primary'}>
                {line.shortage ? `Short ${line.shortage} units` : 'Stock covers demand'}
              </span>
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:grid-cols-4">
              {[
                ['Units remaining', line.remaining], ['Available to this order', line.availableToOrder],
                ['Reserved for this order', line.reservedForOrder], ['Reserved elsewhere', line.reservedElsewhere],
              ].map(([label, quantity]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="mt-1 text-base font-semibold tabular-nums text-heading">{quantity}</dd>
                </div>
              ))}
            </dl>
            <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
              {line.eligibleOnHand} eligible lot units before reservations.
              {line.bins.length > 0 && ` Bins with eligible lots ${line.bins.slice(0, 6).join(', ')}`}
              {line.bins.length > 6 && ` and ${line.bins.length - 6} more`}
            </p>
            {line.archived && <p className="text-sm text-muted-foreground">Review this inactive or unavailable product.</p>}
            {line.serialTracked && <p className="text-sm text-muted-foreground">Verify serial scans before shipping.</p>}
          </li>
        ))}
      </ul>}
      {order.href && <div className="flex flex-wrap gap-x-4 text-sm font-medium text-primary">
        <Link className="inline-flex min-h-11 items-center underline underline-offset-4" href={order.href}>Open order in Shipping</Link>
        {hasShortage && <>
          <Link className="inline-flex min-h-11 items-center underline underline-offset-4" href="/replenishment">Review replenishment</Link>
          <Link className="inline-flex min-h-11 items-center underline underline-offset-4"
            href={`/warehouse-followups?order=${order.id}&draft=shortage`}>Review shortage follow-up</Link>
        </>}
      </div>}
    </div>
  );
}

function StockEvidence({ stock }: { stock: NonNullable<WarehouseAnswer['stock']> }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Lot totals and bin balances can include the same stock. Use each balance for its own check.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <section aria-label="Inventory by bin" className="min-w-0 rounded-lg border bg-background p-3">
          <h4 className="font-semibold text-heading">Bin balances</h4>
          {stock.bins.length ? <ul className="mt-2 divide-y text-sm">
            {stock.bins.map(bin => <li key={bin.id} className="flex items-baseline justify-between gap-2 py-2">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="font-medium">{bin.code ?? 'Bin unavailable'}</p>
                <p className="text-xs text-muted-foreground">{[bin.warehouse, bin.lot].filter(Boolean).join(' · ')}</p>
              </div>
              <span className="shrink-0 tabular-nums">{bin.quantity} units</span>
            </li>)}
          </ul> : <p className="mt-2 text-sm text-muted-foreground">No positive bin balances recorded.</p>}
          {stock.binRecordCount > stock.bins.length && <p className="mt-2 text-xs text-muted-foreground">Showing {stock.bins.length} of {stock.binRecordCount} bin records.</p>}
          <Link href="/bins" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline">Open Bin Management</Link>
        </section>
        <section aria-label="Inventory by lot" className="min-w-0 rounded-lg border bg-background p-3">
          <h4 className="font-semibold text-heading">Active lots</h4>
          {stock.lots.length ? <ul className="mt-2 divide-y text-sm">
            {stock.lots.map(lot => <li key={lot.id} className="flex items-baseline justify-between gap-2 py-2">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="font-medium">{lot.lot_number}</p>
                <p className="text-xs text-muted-foreground">
                  {[lot.location, lot.expiration_date && `Expiry ${lot.expiration_date}`].filter(Boolean).join(' · ')}
                </p>
              </div>
              <span className="shrink-0 tabular-nums">{lot.quantity_on_hand} units</span>
            </li>)}
          </ul> : <p className="mt-2 text-sm text-muted-foreground">No active lots with stock.</p>}
          {stock.lotCount > stock.lots.length && <p className="mt-2 text-xs text-muted-foreground">Showing {stock.lots.length} of {stock.lotCount} active lots.</p>}
          <Link href="/lots" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline">Open Lots &amp; Serials</Link>
        </section>
      </div>
    </div>
  );
}

function AnswerCard({ answer }: { answer: WarehouseAnswer }) {
  const [copyStatus, setCopyStatus] = useState('');

  async function copyBrief() {
    const next = answer.insight?.nextSteps ?? [];
    const queues = (answer.queues ?? []).filter(queue => queue.count > 0).map(queue => [
      `${queue.label} (${queue.count})`,
      ...queue.records.slice(0, 3).map(record => `• ${record.label} · ${record.detail}`),
    ].join('\n'));
    const brief = [
      `Invexiqs shift briefing · ${new Date(answer.checkedAt).toLocaleString()}`,
      answer.summary, answer.insight?.takeaway,
      ...queues,
      next.length > 0 && ['Next checks', ...next.map(step => `• ${step}`)].join('\n'),
    ].filter(Boolean).join('\n\n');
    try {
      await navigator.clipboard.writeText(brief);
      setCopyStatus('Briefing copied.');
    } catch {
      setCopyStatus('Couldn’t copy the briefing. You can select and copy the text.');
    }
  }

  return (
    <article className="min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-lg font-semibold text-heading [overflow-wrap:anywhere]">{answer.title}</h3>
          <p className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Clock size={13} aria-hidden /> <time dateTime={answer.checkedAt}>{checkedTime(answer.checkedAt)}</time>
          </p>
        </div>
        {answer.brief && <Button variant="outline" size="sm" className="min-h-10" onClick={() => void copyBrief()}>
          <Copy aria-hidden size={15} /> Copy briefing
        </Button>}
      </div>
      {copyStatus && <p role="status" className="text-sm text-muted-foreground">{copyStatus}</p>}
      <p className="text-sm leading-relaxed">{answer.summary}</p>
      {answer.insight && <div className="space-y-2 rounded-lg border border-primary/20 bg-primary/5 p-3.5 text-sm leading-relaxed">
        <p className="flex items-center gap-2 font-semibold text-heading"><Sparkles aria-hidden size={16} className="text-primary" /> Warehouse AI assessment</p>
        <p className="whitespace-pre-line [overflow-wrap:anywhere]">{answer.insight.takeaway}</p>
        {answer.insight.nextSteps.length > 0 && <>
          <p className="pt-1 font-semibold text-heading">Next checks</p>
          <ol className="list-decimal space-y-1 pl-5 [overflow-wrap:anywhere]">
            {answer.insight.nextSteps.map((step, index) => <li key={index}>{step}</li>)}
          </ol>
        </>}
      </div>}
      {answer.order && <OrderEvidence order={answer.order} />}
      {answer.stock && <StockEvidence stock={answer.stock} />}
      {answer.queues?.filter(queue => !answer.brief || queue.count > 0).map(queue => (
        <details key={queue.id} open={!answer.brief || undefined} className="rounded-lg border px-3">
          <summary className="cursor-pointer py-3 text-sm font-medium text-heading">{queue.label} · {queue.count}</summary>
          <QueueRecords queue={queue} />
        </details>
      ))}
    </article>
  );
}

type Exchange = { question: string; answer: WarehouseAnswer };

export function WarehouseAiWorkspace() {
  const [brief, setBrief] = useState<WarehouseBrief | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [briefError, setBriefError] = useState('');
  const [question, setQuestion] = useState('');
  const [thread, setThread] = useState<Exchange[]>([]);
  const [pending, setPending] = useState('');
  const [askError, setAskError] = useState('');
  const composer = useRef<HTMLElement>(null);
  const result = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const refreshRequest = useRef<AbortController | null>(null);
  const activeQuestion = useRef<AbortController | null>(null);
  const latest = thread[0];

  const refresh = useCallback(async () => {
    if (refreshRequest.current) return;
    const controller = new AbortController();
    refreshRequest.current = controller;
    setRefreshing(true);
    setBriefError('');
    try {
      const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Couldn’t refresh live queues.');
      if (!controller.signal.aborted) setBrief(data);
    } catch (error) {
      if (!controller.signal.aborted) setBriefError(error instanceof Error ? error.message : 'Couldn’t refresh live queues.');
    } finally {
      if (refreshRequest.current === controller) {
        refreshRequest.current = null;
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 300000);
    return () => {
      window.clearInterval(timer);
      refreshRequest.current?.abort();
      refreshRequest.current = null;
      activeQuestion.current?.abort();
      activeQuestion.current = null;
    };
  }, [refresh]);

  useEffect(() => {
    if (latest && result.current && result.current.getBoundingClientRect().top > window.innerHeight - 160) {
      result.current.scrollIntoView({ block: 'start' });
    }
  }, [latest]);

  async function ask(prompt: string) {
    const text = prompt.trim();
    if (!text || activeQuestion.current) return;
    const controller = new AbortController();
    activeQuestion.current = controller;
    setPending(text);
    setAskError('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: text, reference: latest?.answer.reference }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Couldn’t answer this question.');
      if (controller.signal.aborted) return;
      setThread(previous => [{ question: text, answer: data }, ...previous].slice(0, 6));
      setQuestion('');
    } catch (error) {
      if (!controller.signal.aborted) setAskError(error instanceof Error ? error.message : 'Couldn’t answer this question.');
    } finally {
      if (activeQuestion.current === controller) {
        activeQuestion.current = null;
        setPending('');
      }
    }
  }

  function startLookup(prefix: string) {
    setQuestion(prefix);
    input.current?.focus();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ask(question);
  }

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <header className="rounded-xl border border-white/10 bg-gradient-to-br from-[#2d183e] to-[#44215e] p-5 text-white sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              <Sparkles aria-hidden className="shrink-0 text-[#ff987e]" /> Warehouse AI
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-white/85 sm:text-base">
              Build a shift briefing, check what’s blocking an order, and trace stock to its bins and lots.
            </p>
          </div>
          <p className="inline-flex items-center gap-1.5 rounded-full border border-white/25 px-3 py-1.5 text-xs font-medium text-white">
            <LockKeyhole aria-hidden size={13} /> Read-only manager access
          </p>
        </div>
      </header>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <section ref={composer} className="scroll-mt-4 space-y-4 rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="warehouse-question-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="warehouse-question-heading" className="text-lg font-semibold text-heading">Ask about your warehouse</h2>
              {thread.length > 0 && <button type="button" disabled={Boolean(pending)}
                onClick={() => { setThread([]); setQuestion(''); setAskError(''); input.current?.focus(); }}
                className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4 disabled:opacity-50">
                New conversation
              </button>}
            </div>
            <div className="grid gap-2 min-[500px]:grid-cols-3">
              <Button variant="outline" className="min-h-11 justify-start" disabled={Boolean(pending)} onClick={() => void ask('Build my shift briefing')}>
                <ClipboardList aria-hidden size={16} /> Shift briefing
              </Button>
              <Button variant="outline" className="min-h-11 justify-start" disabled={Boolean(pending)} onClick={() => startLookup('Check order ')}>
                <Truck aria-hidden size={16} /> Check an order
              </Button>
              <Button variant="outline" className="min-h-11 justify-start" disabled={Boolean(pending)} onClick={() => startLookup('Find SKU ')}>
                <PackageSearch aria-hidden size={16} /> Locate stock
              </Button>
            </div>
            <form onSubmit={submit} className="space-y-2">
              <label htmlFor="warehouse-question" className="sr-only">Warehouse question</label>
              <textarea ref={input} id="warehouse-question" rows={3} maxLength={500} required disabled={Boolean(pending)}
                className="block min-h-24 w-full resize-y rounded-lg border bg-background px-3 py-2.5 text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                placeholder={latest?.answer.reference ? 'Ask a follow-up about this record…' : 'Which orders have been waiting the longest?'}
                value={question} onChange={event => setQuestion(event.target.value)} />
              <div className="flex flex-wrap items-center justify-between gap-2">
                {latest?.answer.reference
                  ? <p className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">Following up on {latest.answer.reference.value}</p>
                  : <span className="text-xs text-muted-foreground">{question.length}/500</span>}
                <Button type="submit" className="min-h-11 w-full sm:ml-auto sm:w-auto" disabled={Boolean(pending || !question.trim())}>
                  <Send aria-hidden size={16} /> Ask Warehouse AI
                </Button>
              </div>
            </form>
          </section>
          {pending && <p role="status" className="rounded-lg border bg-card p-4 text-sm [overflow-wrap:anywhere]">
            Checking records for “{pending}”…
          </p>}
          {askError && <p role="alert" className="rounded-lg border bg-card p-4 text-sm text-destructive">{askError}</p>}
          {!pending && latest && <p role="status" className="sr-only">Answer ready. {latest.answer.title}</p>}
          {latest && <section ref={result} aria-label="Latest Warehouse AI answer" className="scroll-mt-4 space-y-2">
            <p className="ml-auto max-w-[92%] rounded-lg bg-primary/10 px-3.5 py-2.5 text-sm font-medium text-heading [overflow-wrap:anywhere]">{latest.question}</p>
            <AnswerCard key={latest.answer.checkedAt} answer={latest.answer} />
          </section>}
          {thread.length > 1 && <section aria-label="Earlier questions" className="space-y-2">
            <h2 className="text-sm font-semibold text-muted-foreground">Earlier questions</h2>
            {thread.slice(1).map((exchange, index) => <details key={exchange.answer.checkedAt + index} className="rounded-lg border bg-card p-3">
              <summary className="cursor-pointer text-sm font-medium [overflow-wrap:anywhere]">{exchange.question}</summary>
              <div className="mt-3"><AnswerCard answer={exchange.answer} /></div>
            </details>)}
          </section>}
        </div>
        <LiveQueues brief={brief} loading={refreshing} error={briefError} refresh={() => void refresh()}
          ask={prompt => { composer.current?.scrollIntoView({ block: 'start' }); void ask(prompt); }} busy={Boolean(pending)} />
      </div>
    </div>
  );
}
