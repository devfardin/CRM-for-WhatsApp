import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  row: { is_active: true } as Record<string, unknown> | null,
  members: [] as string[],
  updates: [] as Record<string, unknown>[],
}))

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      body,
      status: init?.status ?? 200,
    }),
  },
}))

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => {
    throw new Error('not used')
  },
  requireRole: async () => ({
    accountId: 'acc-1',
    userId: 'user-1',
    role: 'admin',
    supabase: {
      from: (table: string) => {
        const filters: Record<string, string> = {}
        const builder = {
          eq(col: string, val: string) {
            filters[col] = val
            return builder
          },
          async maybeSingle() {
            if (table === 'profiles') {
              const ok = h.members.includes(filters.user_id)
              return { data: ok ? { user_id: filters.user_id } : null, error: null }
            }
            return { data: h.row, error: null }
          },
        }
        return {
          select: () => builder,
          update: (patch: Record<string, unknown>) => ({
            eq: async () => {
              h.updates.push(patch)
              return { error: null }
            },
          }),
        }
      },
    },
  }),
  toErrorResponse: (err: unknown) => ({
    body: { error: err instanceof Error ? err.message : 'error' },
    status: 403,
  }),
}))

import { PATCH, BUSINESS_CONTEXT_MAX_CHARS } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

function patch(body: Record<string, unknown>) {
  return PATCH(
    new Request('http://t/api/ai/behaviour', { method: 'PATCH', body: JSON.stringify(body) }),
  ) as unknown as Promise<{ status: number; body: Record<string, unknown> }>
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.row = { is_active: true }
  h.members = ['user-2']
  h.updates = []
})

describe('PATCH /api/ai/behaviour', () => {
  it('writes only the behaviour columns it was sent', async () => {
    const res = await patch({ system_prompt: '  We are Acme.  ' })
    expect(res.status).toBe(200)
    expect(h.updates).toEqual([{ system_prompt: 'We are Acme.' }])
  })

  it('clears the business context when sent empty', async () => {
    await patch({ system_prompt: '   ' })
    expect(h.updates[0]).toEqual({ system_prompt: null })
  })

  it('rejects business context over the limit', async () => {
    const res = await patch({ system_prompt: 'x'.repeat(BUSINESS_CONTEXT_MAX_CHARS + 1) })
    expect(res.status).toBe(400)
    expect(h.updates).toEqual([])
  })

  it('rejects a handoff target that is not a member', async () => {
    const res = await patch({ handoff_agent_id: 'stranger' })
    expect(res.status).toBe(400)
    expect(h.updates).toEqual([])
  })

  it('clamps the auto-reply cap to 1..20', async () => {
    await patch({ auto_reply_max_per_conversation: 99 })
    expect(h.updates[0]).toEqual({ auto_reply_max_per_conversation: 20 })
  })

  it('forces auto-reply off when the assistant is switched off', async () => {
    await patch({ is_active: false, auto_reply_enabled: true })
    expect(h.updates[0]).toEqual({ is_active: false, auto_reply_enabled: false })
  })

  it('returns 409 when no AI provider is configured yet', async () => {
    h.row = null
    const res = await patch({ system_prompt: 'hi' })
    expect(res.status).toBe(409)
    expect(h.updates).toEqual([])
  })
})
