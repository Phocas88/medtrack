'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { createClient } from '@/lib/supabase/client';

type History = { id: string; curriculum:string; started_at:string; completed_at:string|null; last_score:number|null };
type Practice = {
  mode:'practice'; curriculum:string; score:number|null; attempts:number; completed_at:string|null; certificate_id:string|null;
  evidence:{received:boolean;counted:boolean;shipped:boolean;queried:boolean}; count_id:string;order_id:string;
};
export type AcademyState = Practice | {mode:'launch'; history:History[]};

const questions = [
  {id:'receiving',prompt:'Which value lets you trace a receipt to later stock movements?', choices:[['lot','The lot number'],['price','The selling price']]},
  {id:'counts',prompt:'What should happen before a count variance changes inventory?', choices:[['ignore','Ignore the discrepancy'],['review','Review and approve the difference']]},
  {id:'reservation',prompt:'Which measure accounts for stock committed to other orders?', choices:[['available','Available stock'],['gross','Gross on-hand stock']]},
  {id:'query',prompt:'How many stock units does the SQL exercise return for CARTON?', choices:[['24','24'],['48','48'],['72','72']]},
];
const sql = `WITH sample_stock(sku, bin, quantity) AS (
  VALUES ('CARTON','P-01',24), ('CARTON','B-01',48), ('TAPE','P-01',8)
)
SELECT sku, SUM(quantity) AS stock_units
FROM sample_stock GROUP BY sku ORDER BY sku;`;

function downloadCompletion(id:string, version:string, date:string) {
  const certificate = new Blob([`Invexiqs product training certificate\nWarehouse Associate\nCurriculum ${version}\nCompletion ID ${id}\nCompleted ${date}\n`],
    {type:'text/plain;charset=utf-8'});
  const url = URL.createObjectURL(certificate);
  const download = document.createElement('a');
  download.href=url; download.download='invexiqs-training-certificate.txt'; download.click(); URL.revokeObjectURL(url);
}

export function AcademyWorkspace({initial,unsuccessful}: {initial:AcademyState; unsuccessful:boolean}) {
  const [state,setState] = useState(initial);
  const [answers,setAnswers] = useState<Record<string,string>>({});
  const [rows,setRows] = useState<{sku:string;stock_units:number}[]>();
  const [message,setMessage] = useState(unsuccessful?'The training sandbox could not open. Try again.':'');
  const [busy,setBusy] = useState(false);
  const pending=useRef(false);

  async function practice(action:'refresh'|'query'|'score') {
    if (pending.current || state.mode!=='practice') return;
    pending.current=true; setBusy(true);setMessage('');
    try {
      const db = createClient();
      if (action==='query') {
        const {data,error} = await db.rpc('academy_sample_query');
        if (error) throw new Error(error.message);
        setRows(data);
      }
      if (action==='score') {
        const {data,error} = await db.rpc('score_academy_assessment',{p_version:state.curriculum,p_answers:answers});
        if (error) throw new Error(error.message);
        setMessage(data.completed_at?'Assessment passed. Your course completion is recorded.':`Score ${data.score} of 4. Review the exercises and try again.`);
      }
      const {data,error} = await db.rpc('academy_workspace');
      if (error || !data) throw new Error('The practice workspace could not be loaded.');
      setState(data as AcademyState);
    } catch (error) { setMessage(error instanceof Error?error.message:'Could not confirm the result. Refresh and try again.'); }
    finally { pending.current=false; setBusy(false); }
  }

  if (state.mode==='launch') return <div className="space-y-5">
    <PageHeader title="Warehouse Academy" description="Practice receiving, counts, and fulfillment in a separate sample warehouse." />
    {message && <p role="alert" className="rounded border p-3">{message}</p>}
    <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-6">
      <h2 className="font-semibold">Warehouse Associate</h2>
      <p className="text-sm text-muted-foreground">Practice opens a two-hour sample session in this browser. Sign back in to your workspace after leaving.</p>
      <form method="post" action="/api/demo/session" onSubmit={()=>setBusy(true)}>
        <input type="hidden" name="intent" value="training" />
        <Button type="submit" disabled={busy}>Start Practice</Button>
      </form>
    </section>
    <section className="space-y-2 rounded-xl border bg-card p-4 sm:p-6">
      <h2 className="font-semibold">My Course History</h2>
      {!state.history.length && <p className="text-sm text-muted-foreground">No practice sessions yet.</p>}
      <ul className="divide-y">{state.history.map(run=><li key={run.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
        <span className="text-sm">{new Date(run.started_at).toLocaleDateString()} · {run.completed_at?'Completed':'Incomplete'}</span>
        {run.completed_at && <Button type="button" variant="outline" onClick={()=>downloadCompletion(run.id,run.curriculum,run.completed_at!)}>Download Certificate</Button>}
      </li>)}</ul>
    </section>
  </div>;

  const steps = [
    {label:'Receive four cartons', help:'Receive 4 stock units of HBR-DEMO-KRAFT with lot ACADEMY-RECEIPT-1.',href:'/receive', done:state.evidence.received},
    {label:'Review a count variance',help:'Review and post HBR-DEMO-CC-REVIEW using its saved recount evidence.',href:`/cycle-counts?record=${state.count_id}`,done:state.evidence.counted},
    {label:'Ship the waiting order',help:'Prepare and ship HBR-DEMO-SO-AGING from the sample warehouse.',href:`/ship?order=${state.order_id}`,done:state.evidence.shipped},
  ];
  const ready=Object.values(state.evidence).every(Boolean);
  return <div className="space-y-5">
    <PageHeader title="Warehouse Associate Practice" description="Work through the sample records, then complete the assessment." actions={
      <Button type="button" variant="outline" disabled={busy} onClick={()=>void practice('refresh')}>Check Progress</Button>} />
    {message && <p role="status" className="rounded border bg-card p-3 text-sm">{message}</p>}
    <section aria-label="Warehouse exercises" className="grid gap-3 md:grid-cols-3">{steps.map(step=><article key={step.href}
      className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4">
      <h2 className="font-semibold">{step.label}</h2>
      <p className="grow break-words text-sm text-muted-foreground">{step.help}</p>
      {step.done ? <p className="text-sm font-medium text-primary">Completed</p> : <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline" href={step.href}>Open Exercise</Link>}
    </article>)}</section>
    <section className="space-y-3 rounded-xl border bg-card p-4" aria-label="Read-only SQL practice">
      <h2 className="font-semibold">Summarize Stock with SQL</h2>
      <pre className="overflow-x-auto rounded border bg-muted p-3 text-xs"><code>{sql}</code></pre>
      <Button type="button" variant="outline" disabled={busy} onClick={()=>void practice('query')}>Run Sample Query</Button>
      {rows && <table className="text-sm"><thead><tr><th className="pr-6 text-left" scope="col">SKU</th><th scope="col">Stock units</th></tr></thead>
        <tbody>{rows.map(row=><tr key={row.sku}><td className="pr-6">{row.sku}</td><td>{row.stock_units}</td></tr>)}</tbody></table>}
    </section>
    <form className="space-y-4 rounded-xl border bg-card p-4" onSubmit={event=>{event.preventDefault();void practice('score');}}>
      <h2 className="font-semibold">Assessment</h2>
      {!ready && <p className="text-sm text-muted-foreground">Finish all four exercises before submitting.</p>}
      {questions.map(question=><fieldset key={question.id} className="space-y-1" disabled={busy}>
        <legend className="text-sm font-medium">{question.prompt}</legend>
        {question.choices.map(([key,answer])=><label key={key} className="flex min-h-9 items-center gap-2 text-sm">
          <input required type="radio" name={question.id} value={key} checked={answers[question.id]===key}
            onChange={()=>setAnswers({...answers,[question.id]:key})} />{answer}
        </label>)}
      </fieldset>)}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!ready || busy || Object.keys(answers).length!==questions.length}>Submit Assessment</Button>
        {state.score!==null && <p className="text-sm">Last score {state.score}/4 · {state.attempts} attempts</p>}
        {state.completed_at && state.certificate_id && <Button type="button" variant="outline"
          onClick={()=>downloadCompletion(state.certificate_id!,state.curriculum,state.completed_at!)}>Download Certificate</Button>}
      </div>
    </form>
  </div>;
}
