import type { AnalyticsReport, Metric, ReportPeriod } from './suite-reports';

export type AnalyticsScope = Pick<AnalyticsReport, 'start' | 'end' | 'previous_start' | 'previous_end' | 'currency' | 'previous'> & {
  days: ReportPeriod;
  warehouseId?: string;
  warehouseName?: string;
};

export type DrillSelection = {
  metric: Metric;
  previous?: boolean;
  from?: string;
  to?: string;
  segment?: { key: string; label: string };
};

export type AnalyticsSlice = { key: string; label?: string; value: number };

export type DrillRow = {
  key: string;
  kind: 'product' | 'lot' | 'order' | 'shipment' | 'exception' | 'purchase' | 'count' | 'task';
  record_id: string;
  reference: string;
  label: string;
  warehouse: string | null;
  day: string | null;
  status: string | null;
  amount: number;
  base: number | null;
  detail: string | null;
};

export type DrillResult = { total: number; value: number | null; rows: DrillRow[] };

export function drillSource(row: DrillRow): string {
  switch (row.kind) {
    case 'product': return `/products?record=${row.record_id}`;
    case 'lot': return `/lots?record=${row.record_id}`;
    case 'count': return `/cycle-counts?record=${row.record_id}`;
    case 'task': return `/task-board?record=${row.record_id}`;
    case 'purchase': return `/purchase-orders?po=${row.record_id}`;
    case 'exception': return `/dashboard?q=${encodeURIComponent(row.label)}`;
    case 'order':
    case 'shipment': return `/dashboard?q=${encodeURIComponent(row.reference)}`;
  }
}
