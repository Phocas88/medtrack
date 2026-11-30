'use client';

import type { ReactNode } from 'react';
import type { SuiteProductId } from '@/lib/product-suite';
import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { siteTrafficSession } from '@/lib/site-traffic-client';

export function StartDemoButton({ className, children, switchWorkspace, product }: {
  className?: string;
  children: ReactNode;
  switchWorkspace?: boolean;
  product?: SuiteProductId;
}) {
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    const ready = () => setOpening(false);
    window.addEventListener('pageshow', ready);
    return () => window.removeEventListener('pageshow', ready);
  }, []);
  return (
    <form action="/api/demo/session" method="post" className="contents" onSubmit={event => {
      const field = event.currentTarget.elements.namedItem('traffic_visit');
      if (field instanceof HTMLInputElement) field.value = siteTrafficSession() ?? '';
      setOpening(true);
    }}>
      <input type="hidden" name="traffic_visit" />
      {product && <input type="hidden" name="product" value={product} />}
      {switchWorkspace && <input type="hidden" name="switch" value="demo" />}
      <button type="submit" className={className} disabled={opening} aria-busy={opening}>
        {opening ? <><Loader2 size={16} className="animate-spin" aria-hidden /> Opening demo…</> : children}
      </button>
    </form>
  );
}
