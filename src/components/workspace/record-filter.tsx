'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { uuid } from '@/lib/security';

export function useRecordFilter() {
  const [recordId, setRecordId] = useState<string | null>();
  useEffect(() => {
    const match = uuid.safeParse(new URLSearchParams(window.location.search).get('record'));
    setRecordId(match.success ? match.data : null);
  }, []);

  function clearRecord() {
    const url = new URL(window.location.href);
    url.searchParams.delete('record');
    window.history.replaceState(null, '', url);
    setRecordId(null);
  }

  return { recordId, clearRecord };
}

export function RecordFilterNotice({ onClear }: { onClear: () => void }) {
  return <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/35 px-3 py-2 text-sm">
    <span>Showing the selected record</span>
    <Button type="button" size="sm" variant="outline" onClick={onClear}>Show All Records</Button>
  </div>;
}
