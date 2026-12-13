import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  invitation: { id: 'inv-1', accepted_at: null, expires_at: '2099-01-01T00:00:00Z' } as
    | Record<string, unknown>
    | null,
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  rpc: vi.fn(),
  log: [] as string[],
}))

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }),
  },
}))

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    auth: { admin: { createUser: h.createUser, deleteUser: h.deleteUser } },
    rpc: h.rpc,
    from: (table: string) => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: h.invitation, error: null }) }),
      }),
      delete: () => ({
        eq: async () => {
          if (table === 'accounts') h.log.push('delete-accounts')
          return { error: null }
        },
      }),
    }),
  }),
}))

import { POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

const VALID = { full_name: 'Ana', email: 'ana@example.com', password: 'secret1' }

function register(body: Record<string, unknown>, token = 'tok-1') {
  return POST(
    new Request(`http://t/api/invitations/${token}/register`, {
      method: 'POST',
      headers: { 'x-forwarded-for': `10.0.0.${Math.floor(Math.random() * 250)}` },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ token }) },
  ) as unknown as Promise<{ status: number; body: Record<string, unknown> }>
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.invitation = { id: 'inv-1', accepted_at: null, expires_at: '2099-01-01T00:00:00Z' }
  h.createUser.mockReset().mockResolvedValue({ data: { user: { id: 'u-1' } }, error: null })
  h.deleteUser.mockReset().mockResolvedValue({ error: null })
  h.rpc.mockReset().mockResolvedValue({ error: null })
  h.log = []
})

describe('POST /api/invitations/[token]/register', () => {
  it('creates the user already confirmed, so no confirmation email is sent', async () => {
    const res = await register(VALID)
    expect(res.status).toBe(200)
    expect(h.createUser).toHaveBeenCalledTimes(1)
    const arg = h.createUser.mock.calls[0][0]
    expect(arg.email_confirm).toBe(true)
    expect(arg.email).toBe('ana@example.com')
    expect(h.rpc).toHaveBeenCalledWith('register_invited_user', {
      p_token_hash: expect.any(String),
      p_user_id: 'u-1',
    })
  })

  it('rejects bad input before creating anything', async () => {
    const res = await register({ ...VALID, password: '123' })
    expect(res.status).toBe(400)
    expect(h.createUser).not.toHaveBeenCalled()
  })

  it('rejects a used or expired invitation before creating anything', async () => {
    h.invitation = { id: 'inv-1', accepted_at: '2026-01-01', expires_at: '2099-01-01T00:00:00Z' }
    const res = await register(VALID)
    expect(res.status).toBe(400)
    expect(h.createUser).not.toHaveBeenCalled()
  })

  it('returns 409 when the email already has an account', async () => {
    h.createUser.mockResolvedValue({
      data: { user: null },
      error: { code: 'email_exists', message: 'User already registered' },
    })
    const res = await register(VALID)
    expect(res.status).toBe(409)
  })

  it('deletes the new user when the registration step fails', async () => {
    h.rpc.mockResolvedValue({ error: { code: '22023', message: 'Invitation has expired' } })
    const res = await register(VALID)
    expect(res.status).toBe(400)
    expect(h.deleteUser).toHaveBeenCalledWith('u-1')
    expect(h.log).toEqual(['delete-accounts'])
  })
})
