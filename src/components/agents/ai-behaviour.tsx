'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';
import { fetchAccountMembers, memberLabel } from '@/lib/account/members';
import { invalidateAiAccountStatus } from '@/lib/ai/account-status-cache';
import type { AccountMember } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

// Radix Select can't use an empty-string item value, so "leave unassigned"
// maps to a sentinel that becomes null in the payload.
const HANDOFF_QUEUE = '__queue__';

// Keep in sync with BUSINESS_CONTEXT_MAX_CHARS in
// src/app/api/ai/behaviour/route.ts.
const BUSINESS_CONTEXT_MAX_CHARS = 10000;

/**
 * Admin-only "Behaviour" section: the business context and the assistant's
 * on/off and auto-reply settings. Saves through /api/ai/behaviour, which
 * only writes these fields — the provider and key are never sent.
 */
export function AiBehaviour() {
  const { accountId, accountRole, profileLoading } = useAuth();
  const canEdit = accountRole ? canEditSettings(accountRole) : false;
  const t = useTranslations('Settings.aiConfig');
  const tApi = useTranslations('Agents');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [isActive, setIsActive] = useState(false);
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false);
  const [maxPerConversation, setMaxPerConversation] = useState(3);
  // Empty string = leave unassigned (shared queue).
  const [handoffAgentId, setHandoffAgentId] = useState('');
  const [members, setMembers] = useState<AccountMember[]>([]);

  // Keyed on the account so an in-place account switch refetches.
  const loadedAccountIdRef = useRef<string | null>(null);

  const fetchBehaviour = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/behaviour');
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? t('loadFailed'));
        return;
      }
      setConfigured(Boolean(data.configured));
      if (data.configured) {
        setSystemPrompt(data.system_prompt ?? '');
        setIsActive(Boolean(data.is_active));
        setAutoReplyEnabled(Boolean(data.auto_reply_enabled));
        setMaxPerConversation(data.auto_reply_max_per_conversation ?? 3);
        setHandoffAgentId(data.handoff_agent_id ?? '');
      }
    } catch {
      toast.error(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!accountId || loadedAccountIdRef.current === accountId) return;
    loadedAccountIdRef.current = accountId;
    void fetchBehaviour();
    void fetchAccountMembers().then(setMembers);
  }, [accountId, fetchBehaviour]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/ai/behaviour', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_prompt: systemPrompt.trim() || null,
          is_active: isActive,
          auto_reply_enabled: autoReplyEnabled,
          auto_reply_max_per_conversation: maxPerConversation,
          handoff_agent_id: handoffAgentId || null,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        invalidateAiAccountStatus();
        toast.success(t('saveSuccess'));
        await fetchBehaviour();
      } else {
        toast.error(data.error ?? t('saveFailed'));
      }
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  if (loading || profileLoading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      </div>
    );
  }

  const disabled = !canEdit || saving || !configured;

  return (
    <div className="space-y-6">
      {!canEdit && (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {t('adminOnlyConfig')}
        </p>
      )}
      {!configured && (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {tApi('behaviourNotConfigured')}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('behaviour')}</CardTitle>
          <CardDescription>{t('behaviourDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="ai-prompt">{t('businessContext')}</Label>
            <Textarea
              id="ai-prompt"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder={t('promptPlaceholder')}
              rows={8}
              maxLength={BUSINESS_CONTEXT_MAX_CHARS}
              disabled={disabled}
            />
            <p className="text-right text-xs text-muted-foreground">
              {systemPrompt.length} / {BUSINESS_CONTEXT_MAX_CHARS}
            </p>
          </div>

          <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
            <div>
              <p className="text-sm font-medium text-foreground">{t('enableAssistant')}</p>
              <p className="text-xs text-muted-foreground">{t('enableAssistantDesc')}</p>
            </div>
            <Switch checked={isActive} onCheckedChange={setIsActive} disabled={disabled} />
          </div>

          <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
            <div>
              <p className="text-sm font-medium text-foreground">{t('autoReply')}</p>
              <p className="text-xs text-muted-foreground">{t('autoReplyDesc')}</p>
            </div>
            <Switch
              checked={autoReplyEnabled}
              onCheckedChange={setAutoReplyEnabled}
              disabled={disabled || !isActive}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <Label htmlFor="ai-max">{t('maxAutoReplies')}</Label>
              <p className="text-xs text-muted-foreground">{t('maxAutoRepliesDesc')}</p>
            </div>
            <Input
              id="ai-max"
              type="number"
              min={1}
              max={20}
              value={maxPerConversation}
              onChange={(e) =>
                setMaxPerConversation(Math.min(20, Math.max(1, Number(e.target.value) || 1)))
              }
              disabled={disabled || !autoReplyEnabled}
              className="w-20"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="ai-handoff">{t('handoffTo')}</Label>
            <p className="text-xs text-muted-foreground">{t('handoffToDesc')}</p>
            <Select
              value={handoffAgentId || HANDOFF_QUEUE}
              onValueChange={(v) => setHandoffAgentId(!v || v === HANDOFF_QUEUE ? '' : v)}
              disabled={disabled || !autoReplyEnabled}
            >
              <SelectTrigger id="ai-handoff">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={HANDOFF_QUEUE}>{t('handoffQueue')}</SelectItem>
                {members.map((m) => (
                  <SelectItem key={m.user_id} value={m.user_id}>
                    {memberLabel(m)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={disabled}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {t('save')}
        </Button>
      </div>
    </div>
  );
}
