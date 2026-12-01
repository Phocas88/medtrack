import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { MigrationWorkspace } from './migration-workspace';

export default async function MigrationCenter() {
  const db = await createClient();
  const { data } = await db.rpc('warehouse_upgrade_enabled', { p_feature: 'staged_migration' });
  if (data !== true) notFound();
  return <MigrationWorkspace />;
}
