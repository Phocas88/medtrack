import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { CredentialManager } from './credential-manager';

export default async function DeveloperApiPage() {
  const db = await createClient();
  const gate = await db.rpc('warehouse_upgrade_enabled', { p_feature: 'developer_api' });
  if (gate.data !== true) notFound();
  return <CredentialManager />;
}
