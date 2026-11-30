'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatCurrency, formatUtcDateTime } from '@/lib/format';
import { freightClasses } from '@/lib/freight-ltl';
import { createClient } from '@/lib/supabase/client';
import { ActionForm, checked, Empty, Field, formGrid, Panel, postJson, SelectOption, Submit, textField, useWorkspaceAction } from './workspace-controls';

export type LtlCarrier = { id: string; name: string; test_mode: boolean };
type FreightLoad = { id: string; load_number: number; equipment: string; status: string; carrier: string; planned_pickup: string; tracking_reference: string | null };
type Quote = { id: string; load_id: string; carrier_id: string; carrier_name: string; service_name: string | null;
  amount: number; currency: string; delivery_days: number | null; expires_at: string };
type Booking = { load_id: string; quote_id: string; status: string; confirmation: string | null; pro_number: string | null;
  provider_shipment_id: string | null; error: string | null; created_at: string };
type Delivery = { load_id: string; signed_by: string; delivered_at: string; carrier_reference: string; document_id: string | null };

function contactFields(data: FormData, prefix: string) {
  return Object.fromEntries(['company','person','street','city','region','postal','country','phone','email','locationType']
    .map(key => [key, textField(data, `${prefix}-${key}`)]));
}

function PartyFields({ prefix, title }: { prefix: string; title: string }) {
  return <fieldset className={`${formGrid} rounded border p-3`}>
    <legend className="px-1 text-sm font-semibold">{title}</legend>
    {([['company','Company'],['person','Contact Name'],['street','Street Address'],['city','City'],['region','State or Province'],
      ['postal','Postal Code'],['phone','Phone'],['email','Email']] as const).map(([field, label]) => <Field key={field} label={label}>
      <Input name={`${prefix}-${field}`} type={field==='email' ? 'email' : field==='phone' ? 'tel' : 'text'} maxLength={field==='street' ? 150 : 100} required />
    </Field>)}
    <Field label="Country"><SelectOption name={`${prefix}-country`} placeholder="Select country" options={[{ id:'US',name:'United States' },{ id:'CA',name:'Canada' }]} defaultValue="US" required /></Field>
    <Field label="Location Type"><SelectOption name={`${prefix}-locationType`} placeholder="Select location type" options={[
      { id: 'commercial', name: 'Commercial' }, { id: 'residential', name: 'Residential' }, { id: 'limited_access', name: 'Limited Access' },
    ]} defaultValue="commercial" required /></Field>
  </fieldset>;
}

export function FreightServiceWorkspace({ loads, carriers, quotes, bookings, deliveries, admin, tenantId, userId, asOf }: {
  loads: FreightLoad[]; carriers: LtlCarrier[]; quotes: Quote[]; bookings: Booking[]; deliveries: Delivery[];
  admin: boolean; tenantId: string; userId: string; asOf: number;
}) {
  const [loadId, setLoadId] = useState('');
  const [packages, setPackages] = useState([1]);
  const [selectedQuote, setSelectedQuote] = useState('');
  const { busy, run } = useWorkspaceAction();
  const load = loads.find(item => item.id===loadId);
  const currentQuote = quotes.find(item => item.id===selectedQuote);
  const carrierById = new Map(carriers.map(carrier => [carrier.id, carrier]));
  const bookingByLoad = new Map(bookings.map(booking => [booking.load_id, booking]));
  const deliveryByLoad = new Map(deliveries.map(delivery => [delivery.load_id, delivery]));
  const openLoads = loads.filter(item => item.status==='planned' && item.equipment==='ltl'
    && !['booked','booking','review'].includes(bookingByLoad.get(item.id)?.status ?? '')).map(item => ({ id: item.id, name: `FL-${item.load_number} · ${item.carrier}` }));
  return <div className="space-y-4">
    {admin && <Panel title="Freight Carrier Accounts" description="Connect contracted less-than-truckload rates through the ShipStation API. Use test mode while verifying pickup booking.">
      <ActionForm className={formGrid} onSubmit={(data, form) => void run(async () => {
        await postJson('/api/suite/freight', { action: 'connect', name: textField(data, 'name'), accountId: textField(data, 'account'),
          key: textField(data, 'key'), test: data.has('test') });
        form.reset();
      }, 'Freight provider account verified and saved.')}>
        <Field label="Provider Name"><Input name="name" maxLength={80} required /></Field>
        <Field label="Freight Provider Account ID"><Input name="account" placeholder="se-12345" pattern="se-[0-9]{1,24}" required /></Field>
        <Field label="ShipStation API Key"><Input name="key" type="password" autoComplete="new-password" required /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="test" defaultChecked /> Test Pickup Mode</label>
        <Submit busy={busy}>Save Carrier</Submit>
      </ActionForm>
      {!!carriers.length && <ul className="text-sm">{carriers.map(carrier => <li key={carrier.id}>{carrier.name} · {carrier.test_mode ? 'Test mode' : 'Live mode'}</li>)}</ul>}
    </Panel>}
    <Panel title="Freight Quotes and Pickup Booking" description="Quote a planned LTL load, compare contracted rates, and book a pickup for the selected quote.">
      <Field label="Planned LTL Load"><SelectOption options={openLoads} placeholder="Select a planned LTL load" value={loadId}
        onChange={event => { setLoadId(event.target.value); setSelectedQuote(''); }} /></Field>
      {load && <ActionForm key={load.id} className="space-y-3" onSubmit={data => void run(async () => {
        const result = await postJson<{ quotes: { id: string; amount: number }[] }>('/api/suite/freight', {
          action: 'quote', loadId, carrierId: textField(data, 'carrier'), pickup: textField(data, 'pickup'),
          from: contactFields(data, 'from'), to: contactFields(data, 'to'),
          packages: packages.map(key => ({
            description: textField(data, `description-${key}`), quantity: Number(data.get(`quantity-${key}`)),
            weight: Number(data.get(`weight-${key}`)), length: Number(data.get(`length-${key}`)),
            width: Number(data.get(`width-${key}`)), height: Number(data.get(`height-${key}`)),
            class: textField(data, `class-${key}`), nmfc: textField(data, `nmfc-${key}`) || undefined,
            units: Number(data.get(`units-${key}`)), stackable: data.has(`stackable-${key}`),
          })), liftgatePickup: data.has('liftgatePickup'), liftgateDelivery: data.has('liftgateDelivery'),
        });
        setSelectedQuote(result.quotes.toSorted((a, b) => a.amount - b.amount)[0].id);
        toast.success(`Received ${result.quotes.length} freight ${result.quotes.length === 1 ? 'quote' : 'quotes'}.`);
      })}>
        <div className={formGrid}>
          <Field label="Freight Provider"><SelectOption options={carriers.map(item => ({ id: item.id, name: `${item.name} · ${item.test_mode ? 'Test' : 'Live'}` }))}
            name="carrier" placeholder="Select freight provider" required /></Field>
          <Field label="Pickup Date at Origin"><Input name="pickup" type="date" defaultValue={load.planned_pickup.slice(0,10)} required /></Field>
        </div>
        <PartyFields prefix="from" title="Pickup Contact and Address" />
        <PartyFields prefix="to" title="Delivery Contact and Address" />
        {packages.map(key => <fieldset key={key} className={`${formGrid} rounded border p-3`}>
          <legend className="px-1 text-sm font-semibold">Pallet Group {key}</legend>
          <Field label="Commodity Description"><Input name={`description-${key}`} maxLength={120} required /></Field>
          <Field label="Pallet Count"><Input name={`quantity-${key}`} type="number" min="1" max="100" defaultValue="1" required /></Field>
          <Field label="Commodity Units per Pallet"><Input name={`units-${key}`} type="number" min="1" max="20000" defaultValue="1" required /></Field>
          <Field label="Weight per Pallet (lb)"><Input name={`weight-${key}`} type="number" min="1" step="any" required /></Field>
          <Field label="Length (in)"><Input name={`length-${key}`} type="number" min="1" step="any" required /></Field>
          <Field label="Width (in)"><Input name={`width-${key}`} type="number" min="1" step="any" required /></Field>
          <Field label="Height (in)"><Input name={`height-${key}`} type="number" min="1" step="any" required /></Field>
          <Field label="Freight Class"><SelectOption name={`class-${key}`} options={freightClasses.map(value => ({ id: value, name: value }))} placeholder="Select class" required /></Field>
          <Field label="NMFC Code"><Input name={`nmfc-${key}`} maxLength={30} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name={`stackable-${key}`} /> Stackable Pallets</label>
          <Button type="button" variant="outline" disabled={packages.length===1} onClick={() => setPackages(previous => previous.filter(item => item!==key))}>Remove Pallet Group</Button>
        </fieldset>)}
        <div className="flex flex-wrap gap-3">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="liftgatePickup" /> Liftgate at Pickup</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="liftgateDelivery" /> Liftgate at Delivery</label>
          <Button type="button" variant="outline" disabled={packages.length>=30} onClick={() => setPackages(previous => [...previous, Math.max(...previous)+1])}>Add Pallet Group</Button>
          <Submit busy={busy} disabled={!carriers.length}>Request Quote</Submit>
        </div>
      </ActionForm>}
      {load && <Field label="Compare Quotes"><SelectOption value={selectedQuote} onChange={event => setSelectedQuote(event.target.value)}
        placeholder="Choose a saved quote" options={quotes.filter(quote => quote.load_id===load.id && Date.parse(quote.expires_at)>asOf).map(quote => ({
          id: quote.id, name: [quote.carrier_name, quote.service_name, formatCurrency(quote.amount, quote.currency),
            quote.delivery_days === null ? null : `${quote.delivery_days} days`, carrierById.get(quote.carrier_id)?.test_mode ? 'Test' : null].filter(Boolean).join(' · '),
        }))} /></Field>}
      {load && currentQuote?.load_id === load.id && <ActionForm className={formGrid} onSubmit={data => {
        const test = carrierById.get(currentQuote.carrier_id)?.test_mode;
        if (!window.confirm(`Schedule this ${test ? 'test ' : ''}pickup at the quoted rate ${formatCurrency(currentQuote.amount, currentQuote.currency)}?`)) return;
        void run(async () => {
          const result = await postJson<{ status: string; message?: string; confirmation?: string }>('/api/suite/freight', {
            action: 'book', quoteId: currentQuote.id, start: textField(data, 'start'), end: textField(data, 'end'),
            notes: textField(data, 'notes'),
          });
          if (result.status === 'booked') { toast.success(`Pickup confirmed ${result.confirmation ?? ''}`); setLoadId(''); setSelectedQuote(''); }
          else toast.info(result.message ?? `Pickup status ${result.status}`);
        });
      }}>
        <Field label="Pickup Window Start at Origin"><Input name="start" type="time" defaultValue="08:00" required /></Field>
        <Field label="Pickup Window End at Origin"><Input name="end" type="time" defaultValue="17:00" required /></Field>
        <Field label="Pickup Instructions"><Input name="notes" maxLength={300} /></Field>
        <div className="self-end"><Submit busy={busy}>{carrierById.get(currentQuote.carrier_id)?.test_mode ? 'Book Test Pickup' : 'Book Carrier Pickup'}</Submit></div>
      </ActionForm>}
      {!openLoads.length && <Empty>Create a planned less-than-truckload shipment on the dispatch board to request quotes.</Empty>}
    </Panel>
    <Panel title="Freight Documents and Proof of Delivery">
      {loads.length ? <ul className="space-y-3">{loads.filter(item => item.status!=='cancelled').map(item => {
        const booking = bookingByLoad.get(item.id);
        const needsReview = booking?.status === 'review' || (booking?.status === 'booking' && Date.parse(booking.created_at) + 180000 < asOf);
        const proof = deliveryByLoad.get(item.id);
        const document = `/api/suite/freight/bol/${item.id}`;
        return <li key={item.id} className="space-y-2 rounded border p-3 text-sm">
          <h3 className="font-semibold">FL-{item.load_number} · {item.carrier}</h3>
          <p className="capitalize">{item.status}{booking ? ` · Pickup ${needsReview ? 'needs review' : booking.status}` : ''}</p>
          {booking?.confirmation && <p>Confirmation {booking.confirmation}{booking.pro_number && ` · PRO ${booking.pro_number}`}</p>}
          {booking?.error && <p className="text-destructive">{booking.error}</p>}
          <div className="flex flex-wrap gap-3">
            <a className="text-primary underline" href={document} target="_blank" rel="noreferrer">Print Bill of Lading</a>
            {booking?.provider_shipment_id && booking.status === 'booked' && <a className="text-primary underline" href={`${document}?carrier=1`} target="_blank" rel="noreferrer">Carrier Bill of Lading</a>}
            {proof?.document_id && <a className="text-primary underline" href={`/api/documents/download?id=${proof.document_id}`} target="_blank" rel="noreferrer">Download Delivery Proof</a>}
          </div>
          {admin && (needsReview || (booking?.status === 'booked' && item.status === 'planned')) && <details>
            <summary className="cursor-pointer">Reconcile Carrier Pickup</summary>
            <ActionForm className={formGrid} onSubmit={data => void run(async () => {
              checked(await createClient().rpc('reconcile_freight_pickup', { p_load: item.id,
                p_action: textField(data, 'action'), p_confirmation: textField(data, 'reference') }));
            }, 'Carrier pickup reconciled.')}>
              <Field label="Verified Carrier Result"><SelectOption name="action" placeholder="Choose result" required options={[
                ...(needsReview ? [{ id: 'confirmed', name: 'Pickup Confirmed by Carrier' }] : []),
                { id: 'cancelled', name: 'Carrier Confirmed Absent or Cancelled Pickup' },
              ]} /></Field>
              <Field label="Carrier Confirmation or Review Reference"><Input name="reference" maxLength={120} required /></Field>
              <Submit busy={busy}>Record Carrier Result</Submit>
            </ActionForm>
          </details>}
          {proof && <p>Signed by {proof.signed_by} · {formatUtcDateTime(proof.delivered_at)} · {proof.carrier_reference}</p>}
          {['dispatched','delivered'].includes(item.status) && <details>
            <summary className="cursor-pointer">{proof ? 'Edit Delivery Proof' : 'Record Proof of Delivery'}</summary>
            <ActionForm className={formGrid} onSubmit={(data, form) => void run(async () => {
              const db = createClient();
              const file = data.get('document');
              let documentId: string | null = null;
              let path: string | undefined;
              if (file instanceof File && file.size) {
                const types: Record<string,string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
                if (!types[file.type] || file.size>10000000) throw new Error('Attach a PDF, JPEG, or PNG under 10 MB.');
                documentId = crypto.randomUUID();
                path = `${tenantId}/${documentId}.${types[file.type]}`;
                checked(await db.storage.from('tenant-documents').upload(path, file, { contentType: file.type }));
              }
              try {
                if (documentId && path && file instanceof File) checked(await db.from('documents').insert({
                  id: documentId, tenant_id: tenantId, doc_type: 'other', title: `Delivery proof FL-${item.load_number}`, file_name: file.name,
                  file_url: path, file_size: file.size, mime_type: file.type, entity_type: 'freight_load', entity_id: item.id, uploaded_by: userId,
                }));
                checked(await db.rpc('record_freight_delivery', { p_load: item.id, p_signed: textField(data, 'signer'),
                  p_delivered: new Date(textField(data, 'delivered')).toISOString(), p_reference: textField(data, 'reference'), p_document: documentId }));
              } catch (error) {
                if (documentId && path) {
                  await db.from('documents').delete().eq('id', documentId);
                  await db.storage.from('tenant-documents').remove([path]);
                }
                throw error;
              }
              form.reset();
            }, 'Proof of delivery recorded.')}>
              <Field label="Recipient or Signer"><Input name="signer" maxLength={120} defaultValue={proof?.signed_by} required /></Field>
              <Field label="Delivered (Local Time)"><Input name="delivered" type="datetime-local" required /></Field>
              <Field label="Carrier Delivery Reference"><Input name="reference" maxLength={120} defaultValue={proof?.carrier_reference ?? item.tracking_reference ?? undefined} required /></Field>
              <Field label="Signed Document"><Input name="document" type="file" accept="application/pdf,image/jpeg,image/png" /></Field>
              <Submit busy={busy}>Save Delivery Proof</Submit>
            </ActionForm>
          </details>}
        </li>;
      })}</ul> : <Empty>Freight documents will appear when a load is planned.</Empty>}
    </Panel>
  </div>;
}
