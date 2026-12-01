import { describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

// jwtAuth stand-in: user (D1-reloaded) comes from X-U, jwtPayload carries a stale admin claim.
vi.mock('../../../src/middleware/auth', async (orig) => {
  const real = await orig<typeof import('../../../src/middleware/auth')>()
  return {
    ...real,
    jwtAuth: async (c: any, next: any) => {
      c.set('user', { id: 'u1', role: c.req.header('X-U') })
      c.set('jwtPayload', { userId: 1, role: 'admin', username: 'x' })
      await next()
    },
  }
})

import settingsRouter from '../../../src/handlers/system-settings-router'

const env = { DB: {}, CACHE: { get: async () => null } } as never

describe('F10: admin gates use the D1 role, not the JWT claim', () => {
  const app = new Hono()
  app.route('/api/system', settingsRouter)

  it('demoted agent with admin claim gets 403 on PUT /api/system/settings', async () => {
    const res = await app.request('/api/system/settings', { method: 'PUT', headers: { 'X-U': 'agent' }, body: '{}' }, env)
    expect(res.status).toBe(403)
  })

  it('admin passes the gate (reaches handler)', async () => {
    const res = await app.request('/api/system/settings', { method: 'PUT', headers: { 'X-U': 'admin' }, body: '{}' }, env)
    expect(res.status).not.toBe(403)
  })
})
