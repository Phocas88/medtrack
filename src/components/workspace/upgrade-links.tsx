'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/components/providers/auth-provider';
import { Button } from '@/components/ui/button';
import { createClient } from '@/lib/supabase/client';

const upgrades = [
  {feature:'staged_migration',href:'/migration-center',label:'Migration Center',admin:false},
  {feature:'developer_api',href:'/developer-api',label:'Developer API',admin:true},
  {feature:'academy_training',href:'/academy-training',label:'Warehouse Academy',admin:false},
  {feature:'three_pl',href:'/three-pl-billing',label:'3PL Pilot Billing',admin:true},
];

export function UpgradeLinks() {
  const {tenantId,role,demoExpiresAt} = useAuth();
  const [access,setAccess] = useState<{tenant:string;enabled:string[]}>();
  useEffect(() => {
    if (!tenantId || demoExpiresAt || (role!=='admin' && role!=='manager')) return;
    const controller=new AbortController();
    const db=createClient();
    void Promise.all(upgrades.map(async choice => ({
      feature:choice.feature,
      enabled:(!choice.admin || role==='admin') && (await db.rpc('warehouse_upgrade_enabled',{p_feature:choice.feature})
        .abortSignal(controller.signal)).data===true,
    }))).then(choices=>{
      if (!controller.signal.aborted) setAccess({tenant:tenantId,enabled:choices.filter(choice=>choice.enabled).map(choice=>choice.feature)});
    });
    return ()=>controller.abort();
  },[tenantId,role,demoExpiresAt]);
  const enabled = upgrades.filter(choice=>access?.tenant===tenantId && access?.enabled.includes(choice.feature) && (!choice.admin || role==='admin'));
  if (demoExpiresAt || !enabled.length || (role!=='admin' && role!=='manager')) return null;
  return <nav aria-label="Workspace tools" className="flex flex-wrap gap-2">
    {enabled.map(choice=><Button key={choice.feature} asChild variant="outline" className="min-h-11"><Link href={choice.href}>{choice.label}</Link></Button>)}
  </nav>;
}
