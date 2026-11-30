import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import { decryptToken } from '@/lib/shopify-crypto';
import { createServiceClient } from '@/lib/supabase/service';

const privateAddresses = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) privateAddresses.addSubnet(address, bits);
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
privateAddresses.addSubnet('2001:db8::', 32, 'ipv6');
privateAddresses.addSubnet('2002::', 16, 'ipv6');

export function wooStoreUrl(input: string) {
  const parsed = new URL(input);
  if (parsed.protocol !== 'https:' || !/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(parsed.hostname)
    || isIP(parsed.hostname) || parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash
    || !/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*$/.test(parsed.pathname)) {
    throw new Error('Enter a public HTTPS WooCommerce store URL.');
  }
  return parsed;
}

export async function wooApi<T>(baseUrl: string, credentials: { key: string; secret: string }, path: string,
  method: 'GET' | 'PUT' = 'GET', data?: object): Promise<T> {
  const url = wooStoreUrl(baseUrl);
  if (!/^\/(?:products|orders)(?:\/[1-9]\d*(?:\/variations\/[1-9]\d*)?)?(?:\?per_page=1)?$/.test(path)) {
    throw new Error('Invalid WooCommerce API resource.');
  }
  const answers = await lookup(url.hostname, { all: true });
  if (!answers.length || answers.some(item => privateAddresses.check(item.address, item.family === 6 ? 'ipv6' : 'ipv4')
    || (item.family === 6 && !globalV6.check(item.address, 'ipv6')))) {
    throw new Error('WooCommerce must resolve to a public store.');
  }
  const selected = answers.find(item => item.family === 4) ?? answers[0];
  const payload = data ? JSON.stringify(data) : undefined;
  return new Promise<T>((resolve, reject) => {
    const call = request({
      hostname: selected.address, port: 443, servername: url.hostname, method, agent: false,
      path: `${url.pathname.replace(/\/$/, '')}/wp-json/wc/v3${path}`,
      checkServerIdentity: (_host, certificate) => checkServerIdentity(url.hostname, certificate),
      headers: {
        Host: url.hostname, Authorization: `Basic ${Buffer.from(`${credentials.key}:${credentials.secret}`).toString('base64')}`,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
      signal: AbortSignal.timeout(15000),
    }, response => {
      if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        reject(new Error(`WooCommerce returned HTTP ${response.statusCode ?? 'unknown'}.`));
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on('error', reject);
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 262144) { call.destroy(new Error('WooCommerce response exceeded the size limit.')); return; }
        chunks.push(chunk);
      });
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T); }
        catch { reject(new Error('WooCommerce returned an invalid response.')); }
      });
    });
    call.on('error', reject);
    call.end(payload);
  });
}

type WooStock = { remoteProduct: number; remoteVariation: number; sku: string; quantity: number };
type WooShipment = { externalId: number; completed: boolean; tracking: string[] };
type WooJob = { kind: 'stock' | 'shipment'; claim_id: string; revision: number; base_url: string; encrypted_key: string; payload: WooStock | WooShipment | null };

export async function drainWooCommerceJobs(limit = 5, scope?: { tenant: string; connection: string }) {
  const db = createServiceClient();
  const { data, error } = await db.rpc('claim_woo_outbound_jobs', {
    p_limit: limit, ...(scope ? { p_tenant: scope.tenant, p_connection: scope.connection } : {}),
  });
  if (error) throw error;
  const outcomes = await Promise.allSettled(((data ?? []) as WooJob[]).map(async job => {
    let failure: string | null = null;
    try {
      if (job.payload) {
        const credentials = JSON.parse(decryptToken(job.encrypted_key)) as { key: string; secret: string };
        if (job.kind === 'stock' && 'sku' in job.payload) {
          const { remoteProduct, remoteVariation, sku, quantity } = job.payload;
          const path = `/products/${remoteProduct}${remoteVariation ? `/variations/${remoteVariation}` : ''}`;
          const remote = await wooApi<{ sku: string }>(job.base_url, credentials, path);
          if (remote.sku !== sku) throw new Error('WooCommerce SKU does not match the Invexiqs mapping.');
          await wooApi(job.base_url, credentials, path, 'PUT', { manage_stock: true, stock_quantity: quantity });
        }
        if (job.kind === 'shipment' && 'externalId' in job.payload) {
          const { externalId, completed, tracking } = job.payload;
          const path = `/orders/${externalId}`;
          const remote = await wooApi<{ status: string }>(job.base_url, credentials, path);
          if (!['processing', 'completed'].includes(remote.status)) throw new Error('WooCommerce order requires a fulfillment review.');
          await wooApi(job.base_url, credentials, path, 'PUT', {
            ...(completed && remote.status === 'processing' ? { status: 'completed' } : {}),
            meta_data: [{ key: 'invexiqs_tracking_numbers', value: tracking }],
          });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      failure = /^(WooCommerce (returned HTTP|SKU does not|order requires|response exceeded|returned an invalid|must resolve)|Enter a public)/.test(message)
        ? message : 'WooCommerce sync could not connect. Verify the store and permissions.';
    }
    const result = await db.rpc('finish_woo_outbound_job', { p_claim: job.claim_id, p_revision: job.revision, p_error: failure });
    if (result.error) throw result.error;
    return Boolean(failure);
  }));
  const failed = outcomes.filter(outcome => outcome.status === 'fulfilled' && outcome.value).length;
  for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
  return { processed: outcomes.length, failed };
}
