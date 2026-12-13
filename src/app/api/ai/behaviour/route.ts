import { NextResponse } from 'next/server'
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** Upper bound for the business-context text sent with every AI call. */
export const BUSINESS_CONTEXT_MAX_CHARS = 10000

/**
 * Behaviour = the business context and the assistant's on/off and
 * auto-reply settings. It lives in its own endpoint so editing it never
 * touches the provider, the encrypted keys, or the model — the owner of
 * those is /api/ai/config. Only the columns below are ever written.
 */
const BEHAVIOUR_COLUMNS =
  'system_prompt, is_active, auto_reply_enabled, auto_reply_max_per_conversation, handoff_agent_id'

/**
 * GET /api/ai/behaviour
 *
 * Any member may read it (same as /api/ai/config) so the inbox can show
 * the current context. `configured: false` means no provider row exists
 * yet, so the behaviour cannot be saved.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()

    const { data, error } = await supabase
      .from('ai_configs')
      .select(BEHAVIOUR_COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle()

    if (error) {
      console.error('[ai/behaviour GET] fetch error:', error)
      return NextResponse.json({ error: t('ai.behaviourLoadFailed') }, { status: 500 })
    }
    if (!data) return NextResponse.json({ configured: false })
    return NextResponse.json({ configured: true, ...data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * PATCH /api/ai/behaviour  (admin+)
 *
 * Partial update: a field that is absent from the body is left as it is.
 */
export async function PATCH(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`ai-behaviour:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: t('common.invalidRequestBody') }, { status: 400 })
    }

    const update: Record<string, unknown> = {}

    if ('system_prompt' in body) {
      const text = typeof body.system_prompt === 'string' ? body.system_prompt.trim() : ''
      if (text.length > BUSINESS_CONTEXT_MAX_CHARS) {
        return NextResponse.json({ error: t('ai.behaviourPromptTooLong') }, { status: 400 })
      }
      update.system_prompt = text || null
    }

    if ('auto_reply_max_per_conversation' in body) {
      let max = Number(body.auto_reply_max_per_conversation)
      if (!Number.isFinite(max)) max = 3
      update.auto_reply_max_per_conversation = Math.min(20, Math.max(1, Math.floor(max)))
    }

    if ('handoff_agent_id' in body) {
      const raw = typeof body.handoff_agent_id === 'string' ? body.handoff_agent_id.trim() : ''
      if (raw) {
        const { data: member } = await supabase
          .from('profiles')
          .select('user_id')
          .eq('account_id', accountId)
          .eq('user_id', raw)
          .maybeSingle()
        if (!member) {
          return NextResponse.json({ error: t('ai.handoffNotMember') }, { status: 400 })
        }
        update.handoff_agent_id = raw
      } else {
        update.handoff_agent_id = null
      }
    }

    if ('is_active' in body) update.is_active = body.is_active === true
    if ('auto_reply_enabled' in body) update.auto_reply_enabled = body.auto_reply_enabled === true

    const { data: existing, error: readErr } = await supabase
      .from('ai_configs')
      .select('is_active')
      .eq('account_id', accountId)
      .maybeSingle()
    if (readErr) {
      console.error('[ai/behaviour PATCH] read error:', readErr)
      return NextResponse.json({ error: t('ai.behaviourSaveFailed') }, { status: 500 })
    }
    if (!existing) {
      return NextResponse.json({ error: t('ai.behaviourNotConfigured') }, { status: 409 })
    }
    // Auto-reply can only run while the assistant is on (effective value,
    // i.e. the new is_active if sent, otherwise the stored one).
    const effectiveActive =
      typeof update.is_active === 'boolean' ? update.is_active : existing.is_active
    const effectiveAutoReply =
      typeof update.auto_reply_enabled === 'boolean'
        ? update.auto_reply_enabled
        : undefined
    if (effectiveAutoReply === true && !effectiveActive) {
      update.auto_reply_enabled = false
    }

    if (Object.keys(update).length === 0) {
      return NextResponse.json({ ok: true })
    }

    const { error: upErr } = await supabase
      .from('ai_configs')
      .update(update)
      .eq('account_id', accountId)
    if (upErr) {
      console.error('[ai/behaviour PATCH] update error:', upErr)
      return NextResponse.json({ error: t('ai.behaviourSaveFailed') }, { status: 500 })
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
