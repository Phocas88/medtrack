'use client';

import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { useAuth } from '@/components/providers/auth-provider';
import { isHarborlineDemoAccount } from '@/lib/harborline-demo';

export function HarborlineDemoLink() {
  const { accountEmail, role, demoExpiresAt } = useAuth();
  if (!demoExpiresAt && (role !== 'manager' || !isHarborlineDemoAccount(accountEmail))) return null;

  return (
    <Link href="/harborline-demo" className="inline-flex min-h-11 items-center gap-2 rounded-md border border-primary/25 bg-primary/5 px-4 py-2 text-sm font-semibold text-primary hover:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
      Harborline walkthrough <ArrowRight aria-hidden size={16} />
    </Link>
  );
}
