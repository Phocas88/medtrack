import { analyticsReportCsv } from '@/lib/analytics-report';
import { uuid } from '@/lib/security';
import { HttpError, requireUser, routeError } from '@/lib/server-auth';
import { createClient } from '@/lib/supabase/server';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = uuid.parse((await params).id);
    const user = await requireUser();
    const db = await createClient();
    const { data, error } = await db.from('analytics_report_runs').select('run_date,data')
      .eq('tenant_id', user.tenant_id).eq('user_id', user.id).eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) throw new HttpError(404, 'Report unavailable');
    return new Response(analyticsReportCsv(data.data), { headers: { 'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="invexiqs-inventory-report-${data.run_date}.csv"`, 'Content-Type': 'text/csv; charset=utf-8' } });
  } catch (error) { return routeError(error); }
}
