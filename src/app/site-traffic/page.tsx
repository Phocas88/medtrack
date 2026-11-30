import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { LockKeyhole } from 'lucide-react';
import { HttpError } from '@/lib/server-auth';
import { requireTrafficOwner } from '@/lib/site-traffic-server';
import { TrafficDashboard } from './traffic-dashboard';

export const metadata: Metadata = { title: 'Site traffic | Invexiqs', robots: { index: false, follow: false } };

export default async function SiteTrafficPage() {
  try {
    await requireTrafficOwner();
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    if (error.status === 401) redirect('/auth/login?redirect=%2Fsite-traffic');
    return <main className="mx-auto max-w-lg space-y-4 px-5 py-16">
      <LockKeyhole aria-hidden className="text-primary" />
      <h1 className="text-2xl font-bold text-heading">Site traffic access</h1>
      <p className="text-muted-foreground">{error.message}</p>
      <Link href="/" className="inline-flex min-h-11 items-center font-semibold text-primary underline">Back to Invexiqs</Link>
    </main>;
  }

  return <TrafficDashboard />;
}
