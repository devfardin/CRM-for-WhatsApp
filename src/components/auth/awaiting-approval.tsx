'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Clock } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';

/**
 * Shown in place of the dashboard while an invited user waits for the
 * account owner to approve them. Nothing from the workspace is loaded.
 */
export function AwaitingApproval() {
  const t = useTranslations('DashboardShell');
  const { signOut } = useAuth();
  const router = useRouter();

  const handleSignOut = async () => {
    await signOut();
    router.push('/login');
  };

  return (
    <div className="flex h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-8 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
          <Clock className="h-6 w-6 text-primary" />
        </div>
        <h1 className="text-xl font-semibold text-foreground">{t('awaitingTitle')}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('awaitingDesc')}</p>
        <Button variant="outline" className="mt-6" onClick={handleSignOut}>
          {t('awaitingSignOut')}
        </Button>
      </div>
    </div>
  );
}
