import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { AcademyWorkspace, type AcademyState } from './academy-workspace';

export default async function AcademyTrainingPage({searchParams}: {searchParams:Promise<{notice?:string}>}) {
  const db = await createClient();
  const {data,error} = await db.rpc('academy_workspace');
  if (error || !data) notFound();
  const {notice} = await searchParams;
  return <AcademyWorkspace initial={data as AcademyState} unsuccessful={notice==='unavailable'} />;
}
