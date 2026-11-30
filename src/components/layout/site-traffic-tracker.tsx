'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { isTrafficPath, trafficChoice, type TrafficChoice } from '@/lib/site-traffic';
import {
  browserPrivacySignal, browserTrafficChoice, onTrafficDomain, sendTraffic,
  trackTrafficAction, trafficPreferencesEvent,
} from '@/lib/site-traffic-client';

function attribution() {
  const tags = new URLSearchParams(location.search);
  const param = (name: string) => tags.get(name)?.slice(0, 64);
  let referrer: string | undefined;
  if (document.referrer) {
    try { referrer = new URL(document.referrer).hostname.slice(0, 253); } catch { /* Ignore invalid referrers. */ }
  }
  return { referrer, utmSource: param('utm_source'), utmMedium: param('utm_medium'), utmCampaign: param('utm_campaign') };
}

export function SiteTrafficTracker() {
  const path = usePathname();
  const [opened, setOpened] = useState(false);
  const [choice, setChoice] = useState<TrafficChoice>();
  const [signal, setSignal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const trackingOff = choice === 'off';

  useEffect(() => {
    if (!onTrafficDomain()) return;
    const refresh = () => { setChoice(browserTrafficChoice()); setSignal(browserPrivacySignal()); };
    refresh();
    const open = () => { refresh(); setOpened(true); };
    window.addEventListener(trafficPreferencesEvent, open);
    return () => window.removeEventListener(trafficPreferencesEvent, open);
  }, []);

  useEffect(() => {
    if (trackingOff || !isTrafficPath(path) || !onTrafficDomain() || browserPrivacySignal() || browserTrafficChoice() === 'off') return;
    const id = crypto.randomUUID();
    const view = sendTraffic({ kind: 'page', id, path, ...attribution() }).catch(() => undefined);
    let activeSince = document.visibilityState === 'visible' ? performance.now() : null;
    let visibleTime = 0;
    let reported = 0;

    function report(final = false) {
      if (activeSince !== null) {
        const now = performance.now();
        visibleTime += now - activeSince;
        activeSince = now;
      }
      const seconds = Math.min(1800, Math.floor(visibleTime / 1000));
      if (seconds <= reported || (!final && seconds - reported < 15)) return;
      reported = seconds;
      void view.then(result => {
        if (result?.session) return sendTraffic({ kind: 'engagement', id, path, session: result.session, seconds }, final);
      }).catch(() => {});
    }
    function visibility() {
      if (document.visibilityState === 'hidden') {
        report(true);
        activeSince = null;
      } else if (activeSince === null) activeSince = performance.now();
    }
    const end = () => report(true);
    const timer = window.setInterval(() => { if (activeSince !== null) report(); }, 15000);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', end);

    const pricing = path === '/' ? document.getElementById('pricing') : null;
    const observer = pricing && new IntersectionObserver(entries => {
      if (entries.some(entry => entry.intersectionRatio >= 0.06)) {
        trackTrafficAction('pricing');
        observer?.disconnect();
      }
    }, { threshold: 0.06 });
    if (pricing && observer) observer.observe(pricing);
    if (path === '/plans') trackTrafficAction('pricing');

    return () => {
      end();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', end);
      observer?.disconnect();
    };
  }, [path, trackingOff]);

  useEffect(() => {
    if (path !== '/' || !onTrafficDomain() || browserPrivacySignal() || browserTrafficChoice()) return;
    const timer = window.setTimeout(() => setOpened(true), 1800);
    return () => window.clearTimeout(timer);
  }, [path]);

  async function save(value: TrafficChoice) {
    setBusy(true);
    setError('');
    try {
      const data = await sendTraffic({ kind: 'preference', value, path: isTrafficPath(path) ? path : '/' });
      const current = trafficChoice(data?.choice);
      if (!current) throw new Error('Preference unavailable');
      setChoice(current);
      setOpened(false);
    } catch {
      setError('Couldn’t save your preference. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (!opened || (!isTrafficPath(path) && path !== '/legal/privacy')) return null;

  return (
    <section aria-label="Analytics preferences" className="fixed inset-x-3 bottom-20 z-30 max-w-md space-y-2.5 rounded-xl border border-brand-control-border bg-brand-white p-4 text-sm text-brand-deep-plum shadow-lg sm:bottom-5 sm:left-5 sm:right-auto">
      <p className="font-semibold">Website analytics</p>
      <p className="leading-relaxed text-brand-muted-gray">{signal
        ? 'Your browser privacy signal turns off website analytics.'
        : 'Allow an optional first-party cookie to distinguish new and returning browsers.'}</p>
      {choice && !signal && <p className="text-xs text-brand-muted-gray">Current setting {choice === 'allow' ? 'allows return-visit measurement' : choice === 'off' ? 'turns analytics off' : 'uses aggregate measurement'}.</p>}
      {error && <p role="alert" className="text-red-800">{error}</p>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {!signal && <>
          <button className="brand-cta min-h-10 px-3 py-1.5 text-sm" type="button" disabled={busy} onClick={() => void save('allow')}>Allow analytics cookie</button>
          <button className="min-h-10 font-semibold underline underline-offset-4" type="button" disabled={busy} onClick={() => void save('aggregate')}>Use aggregate only</button>
          <button className="min-h-10 text-brand-muted-gray underline underline-offset-4" type="button" disabled={busy} onClick={() => void save('off')}>Turn off analytics</button>
        </>}
        <button className="min-h-10 text-brand-muted-gray underline underline-offset-4" type="button" disabled={busy} onClick={() => setOpened(false)}>Close</button>
        {path !== '/legal/privacy' && <Link className="min-h-10 inline-flex items-center text-brand-muted-gray underline underline-offset-4" href="/legal/privacy">Privacy Policy</Link>}
      </div>
    </section>
  );
}

export function SiteTrafficSettingsButton() {
  const [available, setAvailable] = useState(false);
  useEffect(() => { setAvailable(onTrafficDomain()); }, []);
  return available && <button type="button" onClick={() => window.dispatchEvent(new Event(trafficPreferencesEvent))} className="underline underline-offset-4">
    Analytics preferences
  </button>;
}
