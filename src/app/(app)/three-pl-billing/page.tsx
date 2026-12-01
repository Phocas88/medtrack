import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { LogisticsBilling } from './logistics-billing';

export default async function ThreePlBillingPage() {
  const db=await createClient();
  const {data}=await db.rpc('three_pl_billing_enabled');
  if (data!==true) notFound();
  return <LogisticsBilling />;
}
