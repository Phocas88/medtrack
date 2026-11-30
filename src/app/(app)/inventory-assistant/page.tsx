import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { LockKeyhole } from 'lucide-react';
import { inventorySession } from '@/lib/inventory-assistant';
import { HttpError } from '@/lib/server-auth';
import { WarehouseAiWorkspace } from './warehouse-ai-workspace';

export const metadata: Metadata = {
  title: 'Warehouse AI',
  robots: { index: false, follow: false },
};

export default async function InventoryAssistantPage() {
  try {
    await inventorySession();
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    if (error.status === 401) redirect('/auth/login?redirect=%2Finventory-assistant');
    return (
      <section className="max-w-xl space-y-4 rounded-xl border bg-card p-5 sm:p-7">
        <LockKeyhole aria-hidden className="text-primary" />
        <h1 className="text-2xl font-semibold">Warehouse AI access</h1>
        <p className="text-muted-foreground">{error.message}</p>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          <Link href="/dashboard" className="inline-flex min-h-11 items-center font-medium text-primary underline">Back to warehouse</Link>
          <Link href="/#warehouse-ai" className="inline-flex min-h-11 items-center font-medium text-primary underline">View sample answers</Link>
        </div>
      </section>
    );
  }

  return <WarehouseAiWorkspace />;
}
