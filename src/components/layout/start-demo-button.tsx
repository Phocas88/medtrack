'use client';

import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

export function StartDemoButton({ className, children, switchWorkspace }: {
  className?: string;
  children: ReactNode;
  switchWorkspace?: boolean;
}) {
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    const ready = () => setOpening(false);
    window.addEventListener('pageshow', ready);
    return () => window.removeEventListener('pageshow', ready);
  }, []);
  return (
    <form action="/api/demo/session" method="post" className="contents" onSubmit={() => setOpening(true)}>
      {switchWorkspace && <input type="hidden" name="switch" value="demo" />}
      <button type="submit" className={className} disabled={opening} aria-busy={opening}>
        {opening ? <><Loader2 size={16} className="animate-spin" aria-hidden /> Opening demo…</> : children}
      </button>
    </form>
  );
}
