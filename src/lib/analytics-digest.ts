export type DigestSnapshot = {
  report_date: string;
  late_purchase_orders: number;
  overdue_counts: number;
  aging_orders: number;
  carrier_exceptions: number;
};

export function digestCsv(snapshot: DigestSnapshot): string {
  return [
    'Report Date (UTC),Late Purchase Orders,Overdue Counts,Aging Orders,Carrier Exceptions',
    [snapshot.report_date, snapshot.late_purchase_orders, snapshot.overdue_counts, snapshot.aging_orders, snapshot.carrier_exceptions].join(','),
  ].join('\r\n') + '\r\n';
}
