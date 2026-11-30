'use client';

import { isTrafficPath, readTrafficCookie, trafficChoice, trafficChoiceCookie } from '@/lib/site-traffic';

let session: string | undefined;
let pending = Promise.resolve();

export const trafficPreferencesEvent = 'invexiqs-analytics-preferences';

export function browserTrafficChoice() {
  return trafficChoice(readTrafficCookie(document.cookie, trafficChoiceCookie));
}

export function browserPrivacySignal() {
  return navigator.doNotTrack === '1' || (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

export function siteTrafficSession() {
  return session;
}

export function onTrafficDomain() {
  return window.location.origin === 'https://invexiqs.com';
}

export function sendTraffic(payload: Record<string, unknown>, keepalive = false) {
  const job = pending.then(async () => {
    if (!onTrafficDomain()) return;
    const preference = payload.kind === 'preference';
    const previous = browserTrafficChoice();
    if (!preference && (previous === 'off' || browserPrivacySignal())) return;
    const response = await fetch('/api/site-traffic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session, ...payload }),
      referrerPolicy: 'origin',
      keepalive,
    });
    if (!response.ok) throw new Error('Analytics service unavailable');
    if (response.status === 204) return;
    const data = await response.json() as { session?: string; choice?: string };
    if (data.choice === 'off' || (data.choice === 'aggregate' && previous === 'allow')) session = undefined;
    else if (data.session) session = data.session;
    return data;
  });
  pending = job.then(() => undefined, () => undefined);
  return job;
}

export function trackTrafficAction(kind: 'pricing' | 'signup') {
  const path = window.location.pathname;
  if (isTrafficPath(path)) void sendTraffic({ kind, id: crypto.randomUUID(), path }, true).catch(() => {});
}
