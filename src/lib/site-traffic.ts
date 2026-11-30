export const trafficChoiceCookie = 'invexiqs_analytics_choice';
export const trafficIdentityCookie = 'invexiqs_analytics_visit';

export type TrafficChoice = 'allow' | 'aggregate' | 'off';

const marketingPaths = new Set([
  '/', '/demo', '/demo/sample-order', '/suite', '/plans', '/tools', '/install',
  '/windows', '/academy', '/integrations-directory', '/guide', '/support', '/auth/signup',
]);

export function isTrafficPath(path: string) {
  return marketingPaths.has(path) || /^\/suite\/(purchasing|analytics|commerce|pos|shipping|manufacturing)$/.test(path);
}

export function trafficChoice(value: string | undefined): TrafficChoice | undefined {
  return value === 'allow' || value === 'aggregate' || value === 'off' ? value : undefined;
}

export function readTrafficCookie(cookies: string, name: string) {
  const prefix = name + '=';
  return cookies.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length);
}

export type TrafficBreakdown = { label: string; sessions: number; pageviews: number; conversions?: number };
export type TrafficCity = {
  city: string; region: string | null; country: string; latitude: number | null; longitude: number | null;
  sessions: number; browsers: number;
};
export type TrafficReport = {
  from: string;
  through: string;
  zone: string;
  totals: {
    sessions: number; pageviews: number; engaged: number; converting: number; engagedSeconds: number;
    measuredSessions: number; recognizedSessions: number; returningSessions: number; recentSessions: number; unmapped: number;
  };
  audience: { identified: number; new: number; returning: number; repeat: number };
  actions: { pricing: number; demo: number; signup: number; inquiry: number };
  daily: { day: string; sessions: number; pageviews: number; returning: number }[];
  hours: { weekday: number; hour: number; sessions: number }[];
  cities: TrafficCity[];
  groups: Partial<Record<'countries' | 'sources' | 'referrers' | 'campaigns' | 'devices' | 'browsers' | 'systems' | 'entries' | 'exits', TrafficBreakdown[]>>;
  pages: TrafficBreakdown[];
  recent: {
    started_at: string; last_seen: string; country: string | null; region: string | null; city: string | null;
    origin: string; entry_path: string; device: string; views: number; engaged_seconds: number;
    is_returning: boolean | null; browser_code: string | null;
  }[];
};
