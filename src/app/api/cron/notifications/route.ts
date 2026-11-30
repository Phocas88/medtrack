import { drainWooCommerceJobs } from '@/lib/woocommerce-sync';
import { drainIntegrationJobs } from '@/lib/integration-jobs';
import { NextResponse } from 'next/server';
import { POST as checkNotifications } from '@/app/api/notifications/check/route';
import { POST as sendNotifications } from '@/app/api/notifications/send-email/route';
import { createServiceClient } from '@/lib/supabase/service';

export const maxDuration = 300;

async function scheduleCustomReports(db: ReturnType<typeof createServiceClient>) {
  for (let batch = 0; batch < 5; batch++) {
    const { data, error } = await db.rpc('schedule_analytics_reports');
    if (error) throw error;
    if (data < 50) return;
  }
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'Notification scheduler is not configured' }, { status: 503 });
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const db = createServiceClient();
  const tasks = [
    ['shopify', drainIntegrationJobs(8)],
    ['woocommerce', drainWooCommerceJobs(5)],
    ['demo_retention', db.rpc('purge_expired_demo_workspaces', { p_limit: 120 })],
    ['site_traffic_retention', db.rpc('purge_site_traffic')],
    ['cycle_counts', db.rpc('schedule_due_cycle_counts')],
    ['exception_digests', db.rpc('queue_analytics_digests')],
    ['custom_reports', scheduleCustomReports(db)],
    ['privacy_retention', db.from('gdpr_requests').update({ payload: {} }).lt('created_at', new Date(Date.now() - 30*86400000).toISOString())],
  ] as const;
  const outcomes = await Promise.allSettled(tasks.map(([, operation]) => operation));
  const failures: string[] = outcomes.flatMap((outcome, index) =>
    outcome.status === 'rejected' || (outcome.value && 'error' in outcome.value && outcome.value.error) ? [tasks[index][0]] : []);
  for (const task of failures) console.error('Scheduled task failed', { task });

  const workerKey = process.env.NOTIFICATION_API_KEY;
  let emailDelivery = 'unconfigured';
  if (workerKey) {
    const workerRequest = () => new Request('http://internal/notifications', { method: 'POST',
      headers: { 'x-api-key': workerKey, 'x-forwarded-for': 'scheduled-worker' } });
    const checked = await checkNotifications(workerRequest());
    if (!checked.ok) failures.push('notification_check');
    if (process.env.RESEND_API_KEY) {
      const sent = await sendNotifications(workerRequest());
      emailDelivery = sent.ok ? 'processed' : 'retry';
      if (!sent.ok) failures.push('email_delivery');
    }
  }

  return NextResponse.json({ success: failures.length === 0, failures, emailDelivery }, { status: failures.length ? 502 : 200 });
}
