'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';
import { AiKnowledgeCard } from '@/components/settings/ai-knowledge';

/**
 * Knowledge base tab on the Agents page. Reads the saved embeddings-key
 * state itself (the Setup form no longer hosts this card), so the search
 * mode shown here always matches what is stored.
 */
export function AiKnowledgeTab() {
  const { accountId, accountRole } = useAuth();
  const canEdit = accountRole ? canEditSettings(accountRole) : false;
  const [loading, setLoading] = useState(true);
  const [hasEmbeddingsKey, setHasEmbeddingsKey] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/ai/config');
        const data = await res.json().catch(() => ({}));
        if (!cancelled) setHasEmbeddingsKey(Boolean(data?.has_embeddings_key));
      } catch {
        // Keyword search is shown when the flag can't be read.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      </div>
    );
  }

  return (
    <AiKnowledgeCard
      accountId={accountId}
      canEdit={canEdit}
      hasEmbeddingsKey={hasEmbeddingsKey}
    />
  );
}
