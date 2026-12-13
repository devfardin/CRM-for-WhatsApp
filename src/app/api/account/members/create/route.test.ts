import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  profile: { account_id: 'acc-1', account_role: 'agent' } as Record<string, unknown> | null,
  invitationInsertError: null as unknown,
  profileUpdateError: null as unknown,
  accountDeleteError: null as unknown,
  role: 'owner' as string,
  log: [] as string[],
}))

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }),
  },
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: async (min: string) => {
    if (h.role !== 'owner' && min === 'owner') {
      const err = new Error('forbidden') as Error & { status: number }
      err.status = 403
      throw err
    }
    return { accountId: 'acc-1', userId: 'owner-1', role: h.role, supabase: {} }
  },
  toErrorResponse: (err: unknown) => ({
    body: { error: err instanceof Error ? err.message : 'error' },
    status: (err as { status?: number }).status ?? 500,
  }),
}))

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    auth: { admin: { createUser: h.createUser, deleteUser: h.deleteUser } },
    from: (table: string) => ({
      insert: () => ({
        select: () => ({
          single: async () => {
            h.log.push(`insert-${table}`)
            return h.invitationInsertError
              ? { data: null, error: h.invitationInsertError }
              : { data: { id: 'inv-1' }, error: null }
          },
        }),
      }),
      delete: () => ({
        eq: () => {
          const result = { error: null as unknown }
          const thenable = {
            neq: async () => {
              h.log.push(`delete-${table}`)
              return { error: table === 'accounts' ? h.accountDeleteError : null }
            },
            then: (resolve: (v: unknown) => void) => {
              h.log.push(`delete-${table}`)
              resolve(result)
            },
          }
          return thenable
        },
      }),
      update: () => ({
        eq: async () => {
          h.log.push(`update-${table}`)
          return { error: h.profileUpdateError }
        },
      }),
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: h.profile, error: null }),
        }),
      }),
    }),
  }),
}))

import { POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

const VALID = { full_name: 'Ben', email: 'ben@example.com', password: 'secret1', role: 'agent' }

function create(body: Record<string, unknown>) {
  return POST(
    new Request('http://t/api/account/members/create', { method: 'POST', body: JSON.stringify(body) }),
  ) as unknown as Promise<{ status: number; body: Record<string, unknown> }>
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.role = 'owner'
  h.createUser.mockReset().mockResolvedValue({ data: { user: { id: 'u-9' } }, error: null })
  h.deleteUser.mockReset().mockResolvedValue({ error: null })
  h.profile = { account_id: 'acc-1', account_role: 'agent' }
  h.invitationInsertError = null
  h.profileUpdateError = null
  h.accountDeleteError = null
  h.log = []
})

describe('POST /api/account/members/create', () => {
  it('creates the user with a live invitation token, moves them to the owner account, and uses up the invitation', async () => {
    const res = await create(VALID)
    expect(res.status).toBe(200)
    const meta = h.createUser.mock.calls[0][0].user_metadata
    expect(h.createUser.mock.calls[0][0].email_confirm).toBe(true)
    expect(typeof meta.invite_token).toBe('string')
    expect(h.log).toEqual([
      'insert-account_invitations',
      'update-profiles',
      'delete-accounts',
      'update-account_invitations',
    ])
  })

  it('refuses to create an owner', async () => {
    const res = await create({ ...VALID, role: 'owner' })
    expect(res.status).toBe(400)
    expect(h.createUser).not.toHaveBeenCalled()
  })

  it('refuses invalid input', async () => {
    const res = await create({ ...VALID, password: '123' })
    expect(res.status).toBe(400)
    expect(h.createUser).not.toHaveBeenCalled()
  })

  it('returns 409 when the email already exists and removes the unused invitation', async () => {
    h.createUser.mockResolvedValue({ data: { user: null }, error: { code: 'email_exists', message: 'exists' } })
    expect((await create(VALID)).status).toBe(409)
    expect(h.log).toContain('delete-account_invitations')
  })

  it('rolls back the user, account and invitation when the move fails', async () => {
    h.profileUpdateError = { code: '42501', message: 'nope' }
    const res = await create(VALID)
    expect(res.status).toBe(500)
    expect(res.body.step).toBe('move')
    expect(res.body.detail).toBe('nope')
    expect(h.deleteUser).toHaveBeenCalledWith('u-9')
    expect(h.log).toEqual(['insert-account_invitations', 'update-profiles', 'delete-account_invitations', 'delete-accounts'])
  })

  it('rolls back when deleting the personal account fails', async () => {
    h.accountDeleteError = { message: 'boom' }
    const res = await create(VALID)
    expect(res.status).toBe(500)
    expect(h.deleteUser).toHaveBeenCalledWith('u-9')
  })

  it('rolls back when the person is not actually on the owner account afterwards', async () => {
    h.profile = { account_id: 'some-other-account', account_role: 'agent' }
    const res = await create(VALID)
    expect(res.status).toBe(500)
    expect(h.deleteUser).toHaveBeenCalledWith('u-9')
  })

  it('is refused for non-owners', async () => {
    h.role = 'admin'
    const res = await create(VALID)
    expect(res.status).toBe(403)
    expect(h.createUser).not.toHaveBeenCalled()
  })
})
