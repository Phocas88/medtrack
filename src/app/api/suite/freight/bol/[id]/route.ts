import { escapeHtml } from '@/lib/html';
import { uuid } from '@/lib/security';
import { HttpError, requireUser, routeError } from '@/lib/server-auth';
import { createServiceClient } from '@/lib/supabase/service';
import { carrierBolUrl, ltlRequest, shipStationId } from '@/lib/freight-ltl';
import { decryptToken } from '@/lib/shopify-crypto';

type Party = { company: string; person: string; phone: string; street: string; city: string; region: string; postal: string; country: string };
type Package = { description: string; quantity: number; weight: number; class: string; nmfc?: string };

function partyAddress(party: Party | undefined, fallback: string) {
  return party ? [party.company, party.street, [party.city, party.region, party.postal, party.country].join(' '),
    party.person, party.phone].map(escapeHtml).join('<br>') : escapeHtml(fallback);
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const id = uuid.parse((await params).id);
    const db = createServiceClient();
    const [access, load, booking, manifest] = await Promise.all([
      db.rpc('suite_workspace_available', { p_tenant: user.tenant_id, p_product: 'shipping' }),
      db.from('freight_loads').select('load_number,location_id,destination,carrier,tracking_reference,planned_pickup')
        .eq('tenant_id', user.tenant_id).eq('id', id).maybeSingle(),
      db.from('freight_ltl_bookings').select('confirmation,pro_number,provider_shipment_id,quote_id')
        .eq('tenant_id', user.tenant_id).eq('load_id', id).eq('status', 'booked').maybeSingle(),
      db.from('freight_load_shipments').select('shipment_id').eq('tenant_id', user.tenant_id).eq('load_id', id),
    ]);
    if (access.error || load.error || booking.error || manifest.error) throw access.error ?? load.error ?? booking.error ?? manifest.error;
    if (!access.data || !load.data) throw new HttpError(404, 'Freight load unavailable.');
    const number = 'FL-' + load.data.load_number;
    let freight: { from?: Party; to?: Party; packages?: Package[]; pickup?: string } = {};
    let carrierName = load.data.carrier;
    if (booking.data?.quote_id) {
      const snapshot = await db.from('freight_ltl_quotes').select('shipment,carrier_id,carrier_name').eq('tenant_id', user.tenant_id).eq('id', booking.data.quote_id).maybeSingle();
      if (snapshot.error) throw snapshot.error;
      freight = snapshot.data?.shipment ?? {};
      carrierName = snapshot.data?.carrier_name ?? carrierName;
      if (new URL(request.url).searchParams.get('carrier') === '1') {
        if (!snapshot.data || !booking.data.provider_shipment_id) throw new HttpError(404, 'Carrier document unavailable.');
        const carrier = await db.from('freight_ltl_carriers').select('encrypted_credentials').eq('tenant_id', user.tenant_id)
          .eq('id', snapshot.data.carrier_id).single();
        if (carrier.error) throw carrier.error;
        const providerId = shipStationId.parse(booking.data.provider_shipment_id);
        const shipment = await ltlRequest<{ documents?: { type: string; url: string }[] }>(
          decryptToken(carrier.data.encrypted_credentials), `/shipments/${providerId}`,
        );
        const bill = shipment.documents?.find(doc => doc.type.toLowerCase()==='bill_of_lading');
        const url = bill && carrierBolUrl(bill.url);
        if (!url) throw new HttpError(404, 'The carrier has not published a bill of lading for this shipment.');
        return new Response(null, { status: 302, headers: { Location: url.href, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } });
      }
    }
    const origin = await db.from('locations').select('name').eq('tenant_id', user.tenant_id).eq('id', load.data.location_id).maybeSingle();
    if (origin.error) throw origin.error;

    const shipmentRows = manifest.data?.map(item => `<li>${escapeHtml(item.shipment_id)}</li>`).join('') ?? '';
    const packageRows = freight.packages?.map(item => `<tr><td>${escapeHtml(item.description)}</td>
      <td>${Number(item.quantity)}</td><td>${Number(item.weight)}</td><td>${Number(item.class)}</td><td>${escapeHtml(item.nmfc ?? '')}</td></tr>`).join('') ?? '';
    return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Bill of Lading ${number}</title><style>
      @page{size:letter;margin:0.6in}body{font:14px system-ui,sans-serif;margin:0 auto;padding:24px;max-width:760px;color:#191321}
      h1,h2,p{margin:0 0 10px}h2{font-size:16px;margin-top:18px}.columns{display:grid;grid-template-columns:1fr 1fr;gap:16px}
      section{padding:12px;border:1px solid #aaa}table{width:100%;border-collapse:collapse}td,th{border:1px solid #bbb;padding:6px;text-align:left}
      .signature{border-bottom:1px solid #333;padding-top:24px;margin:12px 0;min-width:80px}.note{margin-top:20px}li{overflow-wrap:anywhere}
      @media print{body{padding:0;font-size:12px}.screen{display:none}section,tr{break-inside:avoid}}
      @media(max-width:500px){.columns{grid-template-columns:1fr}} </style></head><body>
      <header><h1>Bill of Lading</h1><p>Invexiqs · Freight Load ${number}</p><p class="screen">Use your browser’s print command to print or save a PDF.</p></header>
      <div class="columns"><section><h2>Shipper</h2>${partyAddress(freight.from, origin.data?.name ?? 'Pickup warehouse')}</section>
      <section><h2>Consignee</h2>${partyAddress(freight.to, load.data.destination)}</section></div>
      <h2>Carrier and Pickup</h2><p>${escapeHtml(carrierName)} · ${escapeHtml(freight.pickup ?? load.data.planned_pickup)}</p>
      <p>Confirmation ${escapeHtml(booking.data?.confirmation ?? '________________')} · PRO or reference ${escapeHtml(booking.data?.pro_number ?? load.data.tracking_reference ?? '________________')}</p>
      ${packageRows ? `<h2>Freight</h2><table><thead><tr><th>Description</th><th>Packages</th><th>lb per Package</th><th>Class</th><th>NMFC</th></tr></thead><tbody>${packageRows}</tbody></table>` : ''}
      <h2>Shipment References</h2><ul>${shipmentRows || '<li>Manifest to be completed at dispatch</li>'}</ul>
      <div class="columns"><div class="signature">Shipper signature and date</div><div class="signature">Carrier signature and date</div></div>
      <p class="note">Confirm commodity, count, weight, handling instructions, and carrier terms at pickup.</p>
      </body></html>`, { headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    } });
  } catch (error) { return routeError(error); }
}
