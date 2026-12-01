'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/providers/auth-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { createClient } from '@/lib/supabase/client';

const scopes = ['inventory:read','inventory:receive','events:read'] as const;
type Scope = typeof scopes[number];
type Credential = { id:string; label:string; scopes:Scope[]; expires_at:string; revoked_at:string|null };

export function CredentialManager() {
  const { tenantId, role, demoExpiresAt } = useAuth();
  const [keys,setKeys] = useState<Credential[]>([]);
  const [label,setLabel] = useState('');
  const [selected,setSelected] = useState<Scope[]>(['inventory:read']);
  const [issued,setIssued] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [confirmation,setConfirmation] = useState<{id:string; action:'rotate'|'revoke'}>();

  const load = useCallback(async () => {
    if (!tenantId || role!=='admin' || demoExpiresAt) return;
    const { data,error } = await createClient().from('developer_credentials')
      .select('id,label,scopes,expires_at,revoked_at').eq('tenant_id',tenantId).order('created_at',{ascending:false}).limit(50);
    if (error) setError('Could not load credentials.');
    else setKeys((data??[]) as Credential[]);
  },[tenantId,role,demoExpiresAt]);

  useEffect(() => { void load(); },[load]);
  if (role!=='admin' || demoExpiresAt) return <p>Administrator access is required.</p>;

  async function post(body: unknown) {
    if (busy) return;
    setBusy(true); setIssued(''); setError('');
    try {
      const response = await fetch('/api/v1/credentials',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const result = await response.json();
      if (!response.ok) setError(result.error?.message??'Could not manage the credential.');
      else { setIssued(result.data.token??''); setConfirmation(undefined); await load(); }
    } catch { setError('The request could not be confirmed. Refresh the credential list before retrying.'); }
    finally { setBusy(false); }
  }

  return <div className="space-y-5">
    <PageHeader title="Developer API" description="Issue a warehouse credential with only the access its integration requires." />
    {error && <p role="alert" className="rounded-md border p-3 text-sm">{error}</p>}
    {issued && <section role="status" className="space-y-2 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Copy this key now</h2><p className="text-sm">The key will only be shown once.</p>
      <Input aria-label="New API key" readOnly value={issued} onFocus={event=>event.target.select()} />
      <Button type="button" variant="outline" onClick={()=>setIssued('')}>Hide Key</Button>
    </section>}
    <form className="space-y-3 rounded-lg border bg-card p-4" onSubmit={event=>{
      event.preventDefault(); void post({action:'issue',label,scopes:selected});
    }}>
      <label className="block max-w-sm space-y-1 text-sm">Credential label<Input required value={label} maxLength={80}
        onChange={event=>setLabel(event.target.value)} /></label>
      <fieldset className="flex flex-wrap gap-3 text-sm"><legend className="mb-2 font-medium">Scopes</legend>
        {scopes.map(scope=><label key={scope} className="flex min-h-9 items-center gap-1.5">
          <input type="checkbox" checked={selected.includes(scope)} onChange={event=>setSelected(values=>
            event.target.checked?[...values,scope]:values.filter(item=>item!==scope))} />{scope}
        </label>)}
      </fieldset>
      <Button type="submit" disabled={busy||!label.trim()||!selected.length}>Issue Key</Button>
    </form>
    <section className="space-y-3 rounded-lg border bg-card p-4" aria-label="Issued credentials">
      <h2 className="font-semibold">Issued Credentials</h2>
      {!keys.length && <p className="text-sm text-muted-foreground">No credentials issued.</p>}
      <ul className="divide-y">
        {keys.map(key=><li key={key.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div className="min-w-0"><p className="break-words font-medium">{key.label}</p>
            <p className="text-xs text-muted-foreground">{key.scopes.join(', ')} · {key.revoked_at?'Revoked':`Expires ${new Date(key.expires_at).toLocaleDateString()}`}</p>
          </div>
          {!key.revoked_at && (confirmation?.id===key.id?<div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy} onClick={()=>void post(confirmation.action==='rotate'
              ?{action:'issue',label:key.label,scopes:key.scopes,rotate:key.id}:{action:'revoke',id:key.id})}>
              Confirm {confirmation.action==='rotate'?'Rotation':'Revocation'}
            </Button>
            <Button type="button" variant="outline" onClick={()=>setConfirmation(undefined)}>Cancel</Button>
          </div>:<div className="flex gap-2">
            <Button type="button" variant="outline" onClick={()=>setConfirmation({id:key.id,action:'rotate'})}>Rotate</Button>
            <Button type="button" variant="outline" onClick={()=>setConfirmation({id:key.id,action:'revoke'})}>Revoke</Button>
          </div>)}
        </li>)}
      </ul>
    </section>
  </div>;
}
