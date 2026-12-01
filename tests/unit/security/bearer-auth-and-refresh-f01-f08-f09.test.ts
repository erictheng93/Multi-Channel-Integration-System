import { describe, expect, it, vi } from 'vitest'
import { signJWT, bumpTokensValidAfter } from '@/utils/auth-jwt'

const SECRET = 'test-secret-0000000000000000000000000'
const mockGetUserById = vi.fn()

vi.mock('@/utils/auth', async (orig) => ({
  ...(await orig<typeof import('@/utils/auth')>()),
  getUserById: (...a: unknown[]) => mockGetUserById(...a)
}))

import { validateAccessToken } from '@/middleware/auth'

function kv(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial))
  return {
    get: vi.fn(async (k: string) => m.get(k) ?? null),
    put: vi.fn(async (k: string, v: string) => void m.set(k, v)),
    delete: vi.fn(async (k: string) => void m.delete(k))
  }
}

const mint = (extra: Record<string, unknown>) =>
  signJWT({ userId: 'a1', displayName: 'A', role: 'admin', ...extra } as never, SECRET, 600)

describe('F09 token epoch', () => {
  it('rejects access tokens issued before a credential change', async () => {
    const cache = kv()
    mockGetUserById.mockResolvedValue({ id: 'a1', role: 'agent', isActive: true })
    const old = await mint({ type: 'access', jti: 'j5' })
    await expect(validateAccessToken({ JWT_SECRET: SECRET, CACHE: cache } as never, old)).resolves.toBeTruthy()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 5000)
    await bumpTokensValidAfter(cache as never, 'a1')
    vi.useRealTimers()
    await expect(validateAccessToken({ JWT_SECRET: SECRET, CACHE: cache } as never, old)).rejects.toMatchObject({ status: 401 })
  })
})
