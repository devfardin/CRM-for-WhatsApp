'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Check, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface JoinRequest {
  id: string;
  user_id: string;
  role: string;
  applicant_name: string | null;
  applicant_email: string | null;
  requested_at: string;
}

/**
 * Owner-only queue of invited people waiting for access to the dashboard.
 * Approving moves them into the workspace with the role from their
 * invitation; rejecting returns them to their own empty account.
 */
export function JoinRequestsPanel({ onDecided }: { onDecided?: () => void }) {
  const t = useTranslations('Settings.joinRequests');
  const tRoles = useTranslations('Settings.roles');
  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Shown in the panel itself (not a toast) so the reason stays visible.
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/account/join-requests', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoadError(data.error ?? t('loadFailed'));
        console.error('[JoinRequestsPanel] load failed:', data.detail ?? data.error);
        return;
      }
      setLoadError(null);
      setRequests(data.requests ?? []);
    } catch {
      setLoadError(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (req: JoinRequest, action: 'approve' | 'reject') => {
    setBusyId(req.id);
    try {
      const res = await fetch(`/api/account/join-requests/${req.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t('decideFailed'));
        return;
      }
      toast.success(action === 'approve' ? t('approvedToast') : t('rejectedToast'));
      await load();
      onDecided?.();
    } catch {
      toast.error(t('decideFailed'));
    } finally {
      setBusyId(null);
    }
  };

  if (loading) return null;
  if (loadError) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('loadFailed')}</CardTitle>
          <CardDescription>{loadError}</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  if (requests.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('title', { count: 0 })}</CardTitle>
          <CardDescription>{t('empty')}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('title', { count: requests.length })}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border">
          {requests.map((req) => (
            <li key={req.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {req.applicant_name || req.applicant_email || t('unnamed')}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {req.applicant_email} · {tRoles(req.role)}
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  onClick={() => decide(req, 'approve')}
                  disabled={busyId === req.id}
                >
                  {busyId === req.id ? (
                    <Loader2 className="mr-1 size-4 animate-spin" />
                  ) : (
                    <Check className="mr-1 size-4" />
                  )}
                  {t('approve')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => decide(req, 'reject')}
                  disabled={busyId === req.id}
                >
                  <X className="mr-1 size-4" />
                  {t('reject')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
