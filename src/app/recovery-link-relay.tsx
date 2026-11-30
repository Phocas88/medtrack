'use client';

import { useLayoutEffect } from 'react';
import { homepageRecoveryFragment, recoveryDestinationCookie } from '@/lib/password-recovery';

export function RecoveryLinkRelay() {
  useLayoutEffect(() => {
    const prefix = recoveryDestinationCookie + '=';
    const remembered = document.cookie.split(';').map(cookie => cookie.trim())
      .find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
    const destination = homepageRecoveryFragment(new URL(window.location.href), remembered);
    if (destination) window.location.replace(destination);
  }, []);
  return null;
}
