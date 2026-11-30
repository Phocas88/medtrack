'use client';

import { Analytics } from '@vercel/analytics/react';
import { isTrafficPath } from '@/lib/site-traffic';
import { browserPrivacySignal, browserTrafficChoice } from '@/lib/site-traffic-client';
import { SiteTrafficTracker } from './site-traffic-tracker';

export function SiteAnalytics({ detailed }: { detailed: boolean }) {
  return <><Analytics beforeSend={event => {
    const url = new URL(event.url, window.location.origin);
    if (!isTrafficPath(url.pathname) || browserPrivacySignal() || browserTrafficChoice() === 'off') return null;
    url.search = '';
    url.hash = '';
    return { ...event, url: url.href };
  }} />{detailed && <SiteTrafficTracker />}</>;
}
