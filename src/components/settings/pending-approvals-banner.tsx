'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { UserCheck } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';

/**
 * Owner-only banner on the dashboard: how many invited people are waiting
 * for approval, with a link to review them. Renders nothing for everyone
 * else, and nothing when the count is zero.
 */
export function PendingApprovalsBanner() {
  const { isOwner } = useAuth();
  const t = useTranslations('DashboardShell');
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!isOwner) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/account/join-requests', { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok) setCount((data.requests ?? []).length);
      } catch {
        // Quiet on the dashboard; the Team members tab shows the reason.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOwner]);

  if (!isOwner || count === 0) return null;

  return (
    <Link
      href="/settings?tab=members"
      className="mb-4 flex items-center gap-3 rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 text-sm text-foreground hover:bg-primary/15"
    >
      <UserCheck className="h-4 w-4 text-primary" />
      <span className="font-medium">{t('pendingApprovals', { count })}</span>
      <span className="ml-auto text-primary">{t('reviewApprovals')}</span>
    </Link>
  );
}
