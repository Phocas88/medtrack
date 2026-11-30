import Papa from 'papaparse';

export const reportMetricLabels = {
  received: 'Units Received',
  shipped: 'Units Shipped',
  returned: 'Units Returned',
  net: 'Net Stock Movement',
  movements: 'Stock Movements',
} as const;

export type ReportMetric = keyof typeof reportMetricLabels;
export type AnalyticsResult = {
  start: string;
  end: string;
  groupBy: string;
  metrics: ReportMetric[];
  totalGroups: number;
  totals: Record<ReportMetric, number>;
  rows: ({ bucket: string } & Record<ReportMetric, number>)[];
};

export function analyticsReportCsv(report: AnalyticsResult) {
  return Papa.unparse({
    fields: ['Group', ...report.metrics.map(metric => reportMetricLabels[metric])],
    data: report.rows.map(row => [row.bucket, ...report.metrics.map(metric => Number(row[metric]))]),
  }, { escapeFormulae: true });
}
