'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '@/components/providers/auth-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { exportToCSV } from '@/lib/csv';
import { createClient } from '@/lib/supabase/client';

const services=['receiving','picking','packing','storage','labeling','rework','other'];
const units=['each','order','pallet','pallet_day','bin_day','minute'];
const section='space-y-3 rounded-xl border bg-card p-4 sm:p-5';
const selectClass='min-h-10 w-full rounded border border-input bg-background px-2 py-1 text-sm';
type Client={id:string;code:string;name:string;currency:string;currency_scale:number};
type Rate={id:string;service:string;unit:string;effective_on:string;unit_rate:number;minimum_charge:number};
type Work={id:string;service:string;unit:string;service_date:string;quantity:number;reference:string;evidence:string;
  approval_status:string;charge:number|null;reversed_service:string|null};
type Statement={id:string;starts_on:string;ends_on:string;currency:string;total:number;status:string};
type StatementLine={service_id:string;reference:string;date:string;service:string;unit:string;quantity:number;amount:number};
type Preview={total:number;currency:string;lines:StatementLine[]};
function amount(value:number,currency:string,scale:number) {
  return `${currency} ${Number(value).toLocaleString(undefined,{minimumFractionDigits:scale,maximumFractionDigits:scale})}`;
}

function WorkSelectors() {
  return <div className="grid gap-2 sm:grid-cols-2">
    <label className="text-sm">Service<select required name="service" className={selectClass}>
      {services.map(value=><option key={value} value={value}>{value}</option>)}</select></label>
    <label className="text-sm">Unit<select required name="unit" className={selectClass}>
      {units.map(value=><option key={value} value={value}>{value.replaceAll('_',' ')}</option>)}</select></label>
  </div>;
}

export function LogisticsBilling() {
  const {tenantId,role}=useAuth();
  const [clients,setClients]=useState<Client[]>([]);
  const [active,setActive]=useState('');
  const [rates,setRates]=useState<Rate[]>([]);
  const [events,setEvents]=useState<Work[]>([]);
  const [statements,setStatements]=useState<Statement[]>([]);
  const [preview,setPreview]=useState<Preview>();
  const [statement,setStatement]=useState<Statement>();
  const [exportRows,setExportRows]=useState<StatementLine[]>([]);
  const [starts,setStarts]=useState('');
  const [ends,setEnds]=useState('');
  const [review,setReview]=useState<{id:string;action:'cancel'|'finalize'|'reverse'}>();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const pending=useRef(false);
  const workRequest=useRef<string|undefined>();
  const draftRequest=useRef<string|undefined>();
  const adjustmentRequest=useRef<string|undefined>();
  const client=clients.find(row=>row.id===active);

  const loadClients=useCallback(async () => {
    if (!tenantId) return;
    const {data,error}=await createClient().from('logistics_clients').select('id,code,name,currency,currency_scale')
      .eq('tenant_id',tenantId).order('name').limit(100);
    if (error) throw new Error('Could not load billing clients.');
    const list=(data??[]) as Client[];
    setClients(list);
    setActive(current=>list.some(row=>row.id===current)?current:list[0]?.id??'');
  },[tenantId]);

  const loadClient=useCallback(async (signal?:AbortSignal) => {
    if (!tenantId || !active) return;
    const db=createClient();
    const queries=[
      db.from('logistics_rates').select('id,service,unit,effective_on,unit_rate,minimum_charge').eq('tenant_id',tenantId).eq('client_id',active).order('effective_on',{ascending:false}).limit(40),
      db.from('logistics_services').select('id,service,unit,service_date,quantity,reference,evidence,approval_status,charge,reversed_service')
        .eq('tenant_id',tenantId).eq('client_id',active).order('service_date',{ascending:false}).limit(50),
      db.from('logistics_statements').select('id,starts_on,ends_on,currency,total,status').eq('tenant_id',tenantId)
        .eq('client_id',active).order('ends_on',{ascending:false}).limit(30),
    ] as const;
    if (signal) queries.forEach(query=>query.abortSignal(signal));
    const [rateResult,eventResult,statementResult]=await Promise.all(queries);
    if (signal?.aborted) return;
    if (rateResult.error || eventResult.error || statementResult.error) throw new Error('Could not load this client’s billing records.');
    setRates((rateResult.data??[]) as Rate[]);
    setEvents((eventResult.data??[]) as Work[]);
    setStatements((statementResult.data??[]) as Statement[]);
  },[tenantId,active]);

  useEffect(()=>{void loadClients().catch(error=>setMessage(error.message));},[loadClients]);
  useEffect(()=>{
    const controller=new AbortController();
    void loadClient(controller.signal).catch(error=>{if(!controller.signal.aborted)setMessage(error.message);});
    return ()=>controller.abort();
  },[loadClient]);

  function resetClient(next:string) {
    setActive(next);setRates([]);setEvents([]);setStatements([]);setPreview(undefined);setStatement(undefined);
    setReview(undefined);setExportRows([]);draftRequest.current=undefined;workRequest.current=undefined;
  }

  async function run(action:()=>Promise<void>) {
    if(pending.current)return;
    pending.current=true;setBusy(true);setMessage('');
    try { await action(); }
    catch (error) { setMessage(error instanceof Error?error.message:'Could not confirm the request. Review the saved records.'); }
    finally { pending.current=false;setBusy(false); }
  }

  async function rpc<T>(name:string,args:Record<string,unknown>) {
    const {data,error}=await createClient().rpc(name,args);
    if(error)throw new Error(error.message);
    return data as T;
  }

  function submit(event:FormEvent<HTMLFormElement>,action:(fields:FormData)=>Promise<void>) {
    event.preventDefault();
    const fields=new FormData(event.currentTarget);
    void run(()=>action(fields));
  }

  function changeRange(value:string,field:'start'|'end') {
    if(field==='start')setStarts(value);else setEnds(value);
    setPreview(undefined);draftRequest.current=undefined;
  }

  async function inspect(entry:Statement) {
    const {data,error}=await createClient().from('logistics_statement_lines').select('service_snapshot')
      .eq('tenant_id',tenantId!).eq('statement_id',entry.id).limit(500);
    if(error)throw new Error('Could not open the statement lines.');
    setStatement(entry);setExportRows((data??[]).map(row=>row.service_snapshot as StatementLine));
  }

  if(role!=='admin')return <p>Administrator access is required.</p>;
  return <div className="space-y-5">
    <PageHeader title="3PL Pilot Billing" description="Record completed manual services and prepare client billing statements." />
    {message&&<p role="alert" className="rounded border bg-card p-3 text-sm">{message}</p>}
    <form className={section} onSubmit={event=>submit(event,async fields=>{
      const id=await rpc<string>('register_logistics_client',{p_code:String(fields.get('code')).toUpperCase(),
        p_name:fields.get('name'),p_currency:String(fields.get('currency')).toUpperCase(),p_scale:Number(fields.get('scale'))});
      await loadClients();resetClient(id);
    })}>
      <h2 className="font-semibold">Add a Billing Client</h2>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-sm">Client code<Input required name="code" maxLength={30} /></label>
        <label className="text-sm">Client name<Input required name="name" maxLength={150} /></label>
        <label className="text-sm">Currency<Input required name="currency" placeholder="USD" maxLength={3} minLength={3} /></label>
        <label className="text-sm">Currency decimals<Input required type="number" name="scale" min={0} max={4} step={1} defaultValue={2} /></label>
      </div>
      <Button type="submit" disabled={busy}>Add Client</Button>
    </form>
    {clients.length>0&&<label className="block max-w-md text-sm font-medium">Billing Client
      <select className={selectClass} value={active} disabled={busy} onChange={event=>resetClient(event.target.value)}>
        {clients.map(row=><option key={row.id} value={row.id}>{row.name} · {row.code}</option>)}
      </select></label>}
    {client&&<>
      <div className="grid gap-4 lg:grid-cols-2">
        <form className={section} onSubmit={event=>submit(event,async fields=>{
          await rpc('add_logistics_rate',{p_client:active,p_service:fields.get('service'),p_unit:fields.get('unit'),
            p_effective:fields.get('date'),p_rate:fields.get('rate'),p_minimum:fields.get('minimum')});
          await loadClient();setMessage('Rate version saved.');
        })}>
          <h2 className="font-semibold">Add a Rate Version</h2>
          <WorkSelectors />
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="text-sm">Effective date<Input required name="date" type="date" /></label>
            <label className="text-sm">Per unit<Input required name="rate" type="number" min={0} step="0.0001" /></label>
            <label className="text-sm">Minimum charge<Input required name="minimum" type="number" min={0} step="0.0001" defaultValue={0} /></label>
          </div>
          <Button type="submit" disabled={busy}>Save Rate</Button>
          {rates.length>0&&<ul className="max-h-40 list-disc space-y-1 overflow-y-auto pl-4 text-xs">
            {rates.map(row=><li key={row.id}>{row.effective_on} · {row.service} · {amount(row.unit_rate,client.currency,client.currency_scale)} / {row.unit.replaceAll('_',' ')}</li>)}
          </ul>}
        </form>
        <form className={section} onChange={()=>{workRequest.current=undefined;}} onSubmit={event=>submit(event,async fields=>{
          workRequest.current??=crypto.randomUUID();
          await rpc('record_logistics_service',{p_id:workRequest.current,p_client:active,p_service:fields.get('service'),
            p_unit:fields.get('unit'),p_date:fields.get('date'),p_quantity:fields.get('quantity'),p_reference:fields.get('reference'),p_evidence:fields.get('evidence')});
          await loadClient();setMessage('Service recorded for approval.');
        })}>
          <h2 className="font-semibold">Record Completed Work</h2>
          <WorkSelectors />
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-sm">Service date<Input required name="date" type="date" /></label>
            <label className="text-sm">Quantity<Input required name="quantity" type="number" min="0.0001" step="0.0001" /></label>
          </div>
          <label className="block text-sm">Unique work reference<Input required name="reference" maxLength={100} /></label>
          <label className="block text-sm">Work evidence<Input required name="evidence" maxLength={1000} /></label>
          <Button type="submit" disabled={busy}>Record Service</Button>
        </form>
      </div>
      <section className={section}>
        <h2 className="font-semibold">Service Ledger</h2>
        {!events.length&&<p className="text-sm text-muted-foreground">No services recorded.</p>}
        <ul className="divide-y">{events.map(entry=><li key={entry.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
          <div className="min-w-0 space-y-1 text-sm">
            <p className="break-words font-medium">{entry.reference} · {entry.service}</p>
            <p className="text-muted-foreground">{entry.service_date} · {entry.quantity} {entry.unit.replaceAll('_',' ')} · {entry.approval_status}
              {entry.charge!==null&&` · ${amount(entry.charge,client.currency,client.currency_scale)}`}</p>
            <p className="break-words text-muted-foreground">{entry.evidence}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {entry.approval_status==='pending'&&<Button type="button" disabled={busy} onClick={()=>void run(async()=>{
              await rpc('review_logistics_service',{p_id:entry.id,p_action:'approve'});
              await loadClient();setPreview(undefined);
            })}>Approve Service</Button>}
            {entry.approval_status!=='cancelled'&&!entry.reversed_service&&<Button type="button" variant="outline"
              onClick={()=>setReview({id:entry.id,action:'cancel'})}>Cancel Service</Button>}
            {entry.approval_status==='approved'&&!entry.reversed_service&&<Button type="button" variant="outline"
              onClick={()=>{adjustmentRequest.current=undefined;setReview({id:entry.id,action:'reverse'});}}>Reverse Finalized Service</Button>}
          </div>
        </li>)}</ul>
      </section>
      <section className={section}>
        <h2 className="font-semibold">Billing Statements</h2>
        <form onSubmit={event=>submit(event,async()=>{
          setPreview(await rpc<Preview>('prepare_logistics_statement',{p_id:null,p_client:active,p_start:starts,p_end:ends,p_draft:false}));
          draftRequest.current=undefined;
        })} className="flex flex-wrap items-end gap-2">
          <label className="text-sm">Period start<Input required type="date" value={starts} onChange={event=>changeRange(event.target.value,'start')} /></label>
          <label className="text-sm">Period end<Input required type="date" value={ends} onChange={event=>changeRange(event.target.value,'end')} /></label>
          <Button type="submit" variant="outline" disabled={busy}>Preview Statement</Button>
        </form>
        {preview&&<div className="space-y-2 rounded-lg border bg-background p-3">
          <p className="text-sm">{preview.lines.length} approved services · {amount(preview.total,preview.currency,client.currency_scale)}</p>
          <ul className="max-h-36 list-disc space-y-1 overflow-y-auto pl-4 text-xs">
            {preview.lines.map(line=><li key={line.service_id}>{line.reference} · {amount(line.amount,preview.currency,client.currency_scale)}</li>)}
          </ul>
          <Button type="button" disabled={busy||!preview.lines.length} onClick={()=>void run(async()=>{
            draftRequest.current??=crypto.randomUUID();
            const result=await rpc<{id:string;total:number;currency:string;status:string}>('prepare_logistics_statement',
              {p_id:draftRequest.current,p_client:active,p_start:starts,p_end:ends,p_draft:true});
            await loadClient();await inspect({...result,starts_on:starts,ends_on:ends});
            setPreview(undefined);
          })}>Create Draft</Button>
        </div>}
        <ul className="space-y-1">{statements.map(entry=><li key={entry.id}>
          <button type="button" className="min-h-11 text-left text-sm text-primary underline"
            onClick={()=>void run(()=>inspect(entry))}>{entry.starts_on} to {entry.ends_on} · {entry.status} · {amount(entry.total,entry.currency,client.currency_scale)}</button>
        </li>)}</ul>
        {statement&&<div className="space-y-2 rounded-lg border p-3">
          <p className="text-sm">{statement.status} · {exportRows.length} services · {amount(statement.total,statement.currency,client.currency_scale)}</p>
          <Button type="button" variant="outline" onClick={()=>exportToCSV(exportRows,'invexiqs-3pl-statement')}>Download Statement CSV</Button>
          {statement.status==='draft'&&<Button type="button" className="ml-2" onClick={()=>setReview({id:statement.id,action:'finalize'})}>Finalize Statement</Button>}
        </div>}
      </section>
      {review&&<form className={section} onSubmit={event=>submit(event,async fields=>{
        if (review.action==='finalize') {
          await rpc('finalize_logistics_statement',{p_id:review.id});
          setStatement(current=>current?{...current,status:'final'}:current);
        } else if (review.action==='reverse') {
          adjustmentRequest.current??=crypto.randomUUID();
          await rpc('reverse_logistics_service',{p_id:adjustmentRequest.current,p_original:review.id,p_date:fields.get('date'),p_reason:fields.get('reason')});
        } else await rpc('review_logistics_service',{p_id:review.id,p_action:'cancel'});
        setReview(undefined);setPreview(undefined);await loadClient();
      })}>
        <h2 className="font-semibold">{review.action==='finalize'?'Confirm Finalization':review.action==='reverse'?'Confirm Adjustment':'Confirm Cancellation'}</h2>
        {review.action==='reverse'&&<>
          <label className="block text-sm">Adjustment date<Input type="date" name="date" required /></label>
          <label className="block text-sm">Reason<Input name="reason" maxLength={1000} required /></label>
        </>}
        <div className="flex gap-2"><Button type="submit" disabled={busy}>Confirm</Button>
          <Button type="button" variant="outline" onClick={()=>setReview(undefined)}>Back</Button></div>
      </form>}
    </>}
  </div>;
}
