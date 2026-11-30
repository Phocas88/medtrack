'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowUpRight, BarChart3, Download, Globe2, LockKeyhole, RefreshCw } from 'lucide-react';
import type { TrafficCity, TrafficReport } from '@/lib/site-traffic';

const ranges = [[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days']] as const;
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const history = 'https://vercel.com/phocas88s-projects/stokora/analytics';
const panel = 'min-w-0 rounded-2xl border bg-card p-4 sm:p-6';
const control = 'min-h-11 rounded-lg border bg-card px-3 py-2 text-sm font-semibold text-foreground hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary';
const number = new Intl.NumberFormat('en-US');
const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
const formats = {
  pages: 'Top pages', entries: 'Landing pages', exits: 'Exit pages', sources: 'Traffic channels',
  referrers: 'Referring sites', campaigns: 'Campaigns', countries: 'Countries',
  devices: 'Devices', browsers: 'Browsers', systems: 'Operating systems',
} as const;

function percent(value: number, total: number) {
  return total ? `${Math.round(1000 * value / total) / 10}%` : '—';
}

function duration(seconds: number) {
  if (!seconds) return '0s';
  const whole = Math.round(seconds);
  return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}m ${whole % 60}s`;
}

function cityName({ city, region, country }: Pick<TrafficCity, 'city' | 'region' | 'country'>) {
  return [city, region, countryNames.of(country) ?? country].filter(Boolean).join(', ');
}

function exportTraffic(report: TrafficReport) {
  const rows: unknown[][] = [
    ['Section', 'Name', 'Value', 'Pageviews', 'Converting visits'],
    ['Period', 'From', report.from], ['Period', 'Through', report.through], ['Period', 'Time zone', report.zone],
    ...Object.entries(report.totals).map(([label, value]) => ['Totals', label, value]),
    ...Object.entries(report.audience).map(([label, value]) => ['Audience', label, value]),
    ...Object.entries(report.actions).map(([label, value]) => ['Actions', label, value]),
    ...report.daily.map(row => ['Daily visits', row.day, row.sessions, row.pageviews]),
    ...report.hours.map(row => ['Hourly visits', weekdays[row.weekday - 1] + ' ' + String(row.hour).padStart(2, '0') + ':00', row.sessions]),
    ...report.cities.map(row => ['Cities', cityName(row), row.sessions]),
    ...report.pages.map(row => ['Pages', row.label, row.sessions, row.pageviews]),
    ...Object.entries(report.groups).flatMap(([group, entries]) => (entries ?? []).map(row => [
      group, row.label, row.sessions, row.pageviews, row.conversions,
    ])),
  ];
  const csv = rows.map(row => row.map(value => {
    const text = String(value ?? '');
    return '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'invexiqs-site-traffic-' + report.through.slice(0, 10) + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Stat({ label, value, detail }: { label: string; value: string | number; detail: string }) {
  return <div className="min-w-0 rounded-xl border bg-card p-3.5 sm:p-4">
    <dt className="min-h-8 text-xs font-semibold leading-tight text-muted-foreground sm:min-h-0 sm:text-sm">{label}</dt>
    <dd className="mt-1.5 break-words text-2xl font-bold tracking-tight text-heading tabular-nums sm:text-3xl">
      {typeof value === 'number' ? number.format(value) : value}
    </dd>
    <dd className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{detail}</dd>
  </div>;
}

function TrafficMap({ cities, unmapped }: { cities: TrafficCity[]; unmapped: number }) {
  const [selected, setSelected] = useState<string>();
  const current = cities.find(city => cityName(city) === selected);
  const dots = cities.filter(city => city.latitude !== null && city.longitude !== null);
  const peak = Math.max(1, ...cities.map(city => city.sessions));

  return <section className={panel} aria-labelledby="traffic-map">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="traffic-map" className="flex items-center gap-2 text-lg font-semibold text-heading"><Globe2 aria-hidden size={18} /> Visitor map</h2>
      <p className="text-xs text-muted-foreground">Approximate cities · Marker size shows visits</p>
    </div>
    <div className="relative mt-4 overflow-hidden rounded-xl border border-brand-border-gray bg-[#f8f4fb] text-brand-deep-plum">
      {/* Natural Earth land outlines in the same projection as the city coordinates. */}
      <Image src="/site-traffic-world.png" alt="World map" width={1000} height={500} className="block h-auto w-full" />
      {dots.map(city => {
        const label = cityName(city);
        const size = 10 + 12 * Math.sqrt(city.sessions / peak);
        return <button key={label} type="button" title={`${label} · ${number.format(city.sessions)} visits`}
          aria-label={`${label}, ${number.format(city.sessions)} visits`} aria-pressed={selected === label}
          onClick={() => setSelected(label)}
          className="absolute grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-royal-plum aria-pressed:z-10"
          style={{ left: `${100 * ((city.longitude ?? 0) + 180) / 360}%`, top: `${100 * (90 - (city.latitude ?? 0)) / 180}%` }}>
          <span aria-hidden className={`rounded-full border-2 border-white shadow ${selected === label ? 'bg-brand-coral ring-2 ring-brand-royal-plum' : 'bg-brand-royal-plum/80'}`}
            style={{ width: size, height: size }} />
        </button>;
      })}
    </div>
    <p className="mt-3 min-h-5 text-sm text-muted-foreground" aria-live="polite">
      {current ? `${cityName(current)} · ${number.format(current.sessions)} visits · ${number.format(current.browsers)} recognized browsers`
        : dots.length ? 'Select a city for its visit count.' : 'City markers appear as visits with location data are measured.'}
    </p>
    <ul className="mt-3 max-h-64 divide-y overflow-y-auto">
      {cities.map(city => <li key={cityName(city)}>
        <button type="button" onClick={() => setSelected(cityName(city))} aria-pressed={selected === cityName(city)}
          className="flex min-h-11 w-full items-baseline justify-between gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-accent aria-pressed:bg-primary/10">
          <span className="break-words font-medium text-heading">{cityName(city)}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">{number.format(city.sessions)}</span>
        </button>
      </li>)}
    </ul>
    {unmapped > 0 && <p className="mt-2 text-xs text-muted-foreground">{number.format(unmapped)} visits had no map coordinates.</p>}
  </section>;
}

function DailyTrend({ daily }: { daily: TrafficReport['daily'] }) {
  const [series, setSeries] = useState<'sessions' | 'pageviews' | 'returning'>('sessions');
  const peak = Math.max(1, ...daily.map(row => row[series]));
  return <section className={panel} aria-labelledby="traffic-trend">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="traffic-trend" className="text-lg font-semibold text-heading">Daily traffic</h2>
      <select aria-label="Traffic trend measure" className={control} value={series} onChange={e => setSeries(e.target.value as typeof series)}>
        <option value="sessions">Visits</option><option value="pageviews">Pageviews</option><option value="returning">Returning visits</option>
      </select>
    </div>
    <div className="mt-5 flex h-36 items-end gap-0.5 border-b pb-1 sm:h-48" aria-hidden="true">
      {daily.map(row => <div key={row.day} className="min-w-0 flex-1 rounded-t bg-primary/70" title={`${row.day} · ${number.format(row[series])}`}
        style={{ height: `${100 * row[series] / peak}%` }} />)}
    </div>
    <div className="mt-2 flex justify-between gap-3 text-xs text-muted-foreground">
      <span>{daily[0]?.day}</span><span>{daily.length > 1 && daily.at(-1)?.day}</span>
    </div>
    <details className="mt-3 rounded-lg border px-3">
      <summary className="cursor-pointer py-2 text-sm font-medium text-primary">Daily counts</summary>
      <div className="max-h-52 overflow-y-auto">
        <table className="w-full text-left text-xs sm:text-sm">
          <thead><tr><th>Date</th><th className="text-right">Visits</th><th className="text-right">Views</th><th className="text-right">Returning</th></tr></thead>
          <tbody className="divide-y">{daily.map(row => <tr key={row.day}>
            <th scope="row" className="py-1.5 font-medium">{row.day}</th>
            <td className="text-right">{number.format(row.sessions)}</td><td className="text-right">{number.format(row.pageviews)}</td>
            <td className="text-right">{number.format(row.returning)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>
  </section>;
}

function TimeOfDay({ cells, zone }: { cells: TrafficReport['hours']; zone: string }) {
  const counts = new Map(cells.map(row => [row.weekday + '/' + row.hour, row.sessions]));
  const peak = Math.max(1, ...cells.map(row => row.sessions));
  const busiest = cells.reduce<TrafficReport['hours'][number] | undefined>((max, row) => !max || row.sessions > max.sessions ? row : max, undefined);
  return <section className={panel} aria-labelledby="traffic-time">
    <h2 id="traffic-time" className="text-lg font-semibold text-heading">Busiest days and hours</h2>
    <p className="mt-1 text-sm text-muted-foreground">{busiest
      ? `${weekdays[busiest.weekday - 1]} at ${String(busiest.hour).padStart(2, '0')}:00 had ${number.format(busiest.sessions)} visits. Times use ${zone}.`
      : `Activity is shown in ${zone} as visits are measured.`}</p>
    <div className="relative mt-4 max-w-full overflow-x-auto" role="region" aria-label="Hourly traffic heatmap" tabIndex={0}>
      <table className="w-full min-w-[37rem] table-fixed border-separate border-spacing-[3px] text-center text-[11px]">
        <thead><tr><th className="w-8 text-left">Day</th>{hours.map(hour => <th key={hour} scope="col" aria-label={hour + ':00'} className="font-medium text-muted-foreground">{hour % 3 === 0 && hour}</th>)}</tr></thead>
        <tbody>{weekdays.map((day, index) => <tr key={day}>
          <th scope="row" className="text-left font-medium text-muted-foreground">{day}</th>
          {hours.map(hour => {
            const count = counts.get((index + 1) + '/' + hour) ?? 0;
            return <td key={hour} className="h-5 rounded-sm bg-muted" title={`${day} ${hour}:00 · ${count} visits`}
              style={count ? { backgroundColor: `rgba(117,68,155,${0.22 + 0.78 * count / peak})` } : undefined}>
              <span className="sr-only">{count} visits</span>
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function Breakdown({ report }: { report: TrafficReport }) {
  const [key, setKey] = useState<keyof typeof formats>('pages');
  const rows = key === 'pages' ? report.pages : report.groups[key] ?? [];
  return <section className={panel} aria-labelledby="traffic-breakdown">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="traffic-breakdown" className="text-lg font-semibold text-heading">Traffic breakdown</h2>
      <select aria-label="Break down traffic by" className={control} value={key} onChange={event => setKey(event.target.value as typeof key)}>
        {Object.entries(formats).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </div>
    {rows.length === 0 ? <p className="mt-4 text-sm text-muted-foreground">No matching traffic for this period.</p> :
      <table className="mt-4 w-full table-fixed text-left text-sm">
        <thead className="text-xs text-muted-foreground"><tr>
          <th className="w-1/2 py-2 font-medium">{formats[key]}</th><th className="text-right font-medium">Visits</th>
          <th className="text-right font-medium">Pageviews</th>
          {key !== 'pages' && <th className="text-right font-medium">Converted</th>}
        </tr></thead>
        <tbody className="divide-y">
          {rows.map(row => <tr key={row.label}>
            <th scope="row" className="py-2 pr-2 text-xs font-medium [overflow-wrap:anywhere] sm:text-sm">{key === 'countries' ? countryNames.of(row.label) ?? row.label : row.label}</th>
            <td className="text-right tabular-nums">{number.format(row.sessions)}</td><td className="text-right tabular-nums">{number.format(row.pageviews)}</td>
            {key !== 'pages' && <td className="text-right tabular-nums">{number.format(row.conversions ?? 0)}</td>}
          </tr>)}
        </tbody>
      </table>}
  </section>;
}

function RecentVisits({ report }: { report: TrafficReport }) {
  const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: report.zone });
  return <section className={panel} aria-labelledby="traffic-recent">
    <h2 id="traffic-recent" className="text-lg font-semibold text-heading">Latest visits</h2>
    <p className="mt-1 text-sm text-muted-foreground">Matching browser codes show visits made with the same permitted cookie.</p>
    {report.recent.length ? <div className="mt-4 overflow-x-auto">
      <table className="w-full min-w-[42rem] text-left text-sm">
        <thead><tr className="border-b text-xs text-muted-foreground">
          {['Arrived', 'City or country', 'Visitor', 'Source and landing page', 'Pages', 'Visible time'].map(label => <th key={label} className="py-2 pr-3 font-semibold">{label}</th>)}
        </tr></thead>
        <tbody className="divide-y">{report.recent.map((row, index) => <tr key={row.started_at + '/' + index}>
          <td className="whitespace-nowrap py-2.5 pr-3">
            <time dateTime={row.started_at}>{date.format(new Date(row.started_at))}</time>
            {row.last_seen !== row.started_at && <span className="block text-xs text-muted-foreground">
              Last seen <time dateTime={row.last_seen}>{date.format(new Date(row.last_seen))}</time>
            </span>}
          </td>
          <td className="max-w-44 py-2.5 pr-3 [overflow-wrap:anywhere]">{row.country ? cityName({ city: row.city ?? '', region: row.region, country: row.country }) : 'Unknown'}</td>
          <td className="py-2.5 pr-3">
            {row.is_returning === null ? 'Aggregate' : row.is_returning ? 'Returning' : 'New'}
            {row.browser_code && <span className="block font-mono text-xs uppercase text-muted-foreground">{row.browser_code}</span>}
          </td>
          <td className="max-w-44 py-2.5 pr-3 [overflow-wrap:anywhere]">{row.origin} · {row.device}<span className="block text-xs text-muted-foreground">{row.entry_path}</span></td>
          <td className="py-2.5 pr-3 tabular-nums">{row.views}</td><td className="py-2.5 pr-3 tabular-nums">{duration(row.engaged_seconds)}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p className="mt-4 text-sm text-muted-foreground">No visits in this period.</p>}
  </section>;
}

export function TrafficDashboard() {
  const [days, setDays] = useState(7);
  const [zone, setZone] = useState('UTC');
  const [localZone, setLocalZone] = useState('UTC');
  const [report, setReport] = useState<TrafficReport>();
  const [revision, setRevision] = useState(0);
  const [working, setWorking] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => { setLocalZone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'); }, []);
  useEffect(() => {
    const controller = new AbortController();
    let fetching = false;
    const request = async () => {
      if (fetching) return;
      fetching = true;
      setWorking(true);
      setError('');
      try {
        const params = new URLSearchParams({ days: String(days), zone });
        const response = await fetch('/api/site-traffic/report?' + params, { cache: 'no-store', signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Couldn’t load site traffic.');
        if (!controller.signal.aborted) setReport(data);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Couldn’t load site traffic.');
      } finally {
        fetching = false;
        if (!controller.signal.aborted) setWorking(false);
      }
    };
    void request();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void request(); }, 60000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [days, zone, revision]);

  const totals = report?.totals;
  return <main className="min-h-screen bg-background text-foreground">
    <div className="border-b bg-brand-deep-plum text-white">
      <div className="mx-auto max-w-7xl px-5 pb-7 pt-5 sm:px-8 sm:pb-9">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link href="/" className="font-semibold underline underline-offset-4">Invexiqs WMS</Link>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-lavender"><LockKeyhole aria-hidden size={13} /> Site owner access</span>
        </div>
        <h1 className="mt-6 flex items-center gap-2.5 text-3xl font-bold tracking-tight sm:text-4xl"><BarChart3 aria-hidden /> Site traffic</h1>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-brand-lavender">See where visitors came from, when they arrived, what they explored, and which visits led to action.</p>
      </div>
    </div>
    <div className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-8 sm:py-7">
      <section aria-label="Report controls" className={panel}>
        <div className="flex flex-wrap items-center gap-2.5">
          <div role="group" aria-label="Date range" className="flex flex-wrap gap-1.5">
            {ranges.map(([value, label]) => <button key={value} type="button" className={control + ' aria-pressed:border-primary aria-pressed:bg-primary/10'} aria-pressed={value === days}
              onClick={() => { if (value !== days) setDays(value); }}>{label}</button>)}
          </div>
          <label className="flex items-center gap-2 text-sm font-medium">Time zone
            <select className={control} value={zone} onChange={event => setZone(event.target.value)}>
              <option value="UTC">UTC</option>{localZone !== 'UTC' && <option value={localZone}>{localZone.replaceAll('_', ' ')}</option>}
            </select>
          </label>
          <button type="button" className={control + ' inline-flex items-center gap-1.5'} disabled={working} onClick={() => setRevision(n => n + 1)}>
            <RefreshCw aria-hidden size={14} /> Refresh
          </button>
          <button type="button" className={control + ' inline-flex items-center gap-1.5'} disabled={!report || working} onClick={() => report && exportTraffic(report)}>
            <Download aria-hidden size={14} /> Export CSV
          </button>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span role="status">{working ? 'Updating report…' : report
            ? `${report.daily[0]?.day} to ${report.daily.at(-1)?.day} · Updated ${new Date(report.through).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: report.zone })} ${report.zone}`
            : 'Report unavailable'}</span>
          <a href={history} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-primary underline">Vercel traffic history <ArrowUpRight aria-hidden size={13} /></a>
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}{report && ' Showing the last successful report.'}</p>}
      </section>

      {report && totals && <>
        {!totals.sessions && <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">No measured visits in this period. Detailed reporting begins as new activity is recorded.</p>}
        <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
          <Stat label="Visits" value={totals.sessions} detail={`${number.format(totals.recentSessions)} seen in the last 5 minutes`} />
          <Stat label="Pageviews" value={totals.pageviews} detail={totals.sessions ? (totals.pageviews / totals.sessions).toFixed(1) + ' pages per visit' : 'Pages per visit unavailable'} />
          <Stat label="New browsers" value={report.audience.new} detail="First recognized in this period" />
          <Stat label="Returning browsers" value={report.audience.returning} detail="Recognized before this period" />
          <Stat label="Recognized browsers" value={report.audience.identified} detail="Distinct browsers that permitted recognition" />
          <Stat label="Repeat browsers" value={report.audience.repeat} detail={percent(report.audience.repeat, report.audience.identified) + ' of recognized browsers visited more than once'} />
          <Stat label="Returning visits" value={totals.returningSessions} detail={percent(totals.returningSessions, totals.recognizedSessions) + ' of visits with browser recognition'} />
          <Stat label="Engagement rate" value={percent(totals.engaged, totals.sessions)} detail={percent(totals.sessions - totals.engaged, totals.sessions) + ' bounce rate'} />
          <Stat label="Average visible time" value={totals.measuredSessions ? duration(totals.engagedSeconds / totals.measuredSessions) : '—'} detail={`Across ${number.format(totals.measuredSessions)} visits with measured time`} />
          <Stat label="Conversion rate" value={percent(totals.converting, totals.sessions)} detail={`${number.format(totals.converting)} visits led to a demo, signup, or inquiry`} />
        </dl>
        <p className="text-xs leading-relaxed text-muted-foreground">Browser recognition was available for {percent(totals.recognizedSessions, totals.sessions)} of measured visits. A visit is engaged after 10 visible seconds, two pageviews, or a conversion.</p>
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <TrafficMap cities={report.cities} unmapped={totals.unmapped} />
          <div className="grid min-w-0 gap-5">
            <DailyTrend daily={report.daily} />
            <section className={panel} aria-label="Conversion actions">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-lg font-semibold text-heading">Conversion actions</h2>
                <p className="text-xs text-muted-foreground">{percent(totals.converting, totals.sessions)} of visits converted</p>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-2.5">
                {([
                  ['Pricing views', report.actions.pricing], ['Demo launches', report.actions.demo],
                  ['Signup requests', report.actions.signup], ['Accepted inquiries', report.actions.inquiry],
                ] as const).map(([label, count]) => <Stat key={label} label={label} value={count} detail={percent(count, totals.sessions) + ' of measured visits'} />)}
              </dl>
            </section>
          </div>
        </div>
        <TimeOfDay cells={report.hours} zone={report.zone} />
        <Breakdown report={report} />
        <RecentVisits report={report} />
      </>}
    </div>
  </main>;
}
