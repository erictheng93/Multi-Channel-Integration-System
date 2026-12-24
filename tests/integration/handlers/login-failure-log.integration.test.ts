// Failed sign-ins and LINE follow/unfollow, written to a real SQLite activities table
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import * as schema from '@/db/schema'
import { createTables } from '@tests/helpers/drizzle-tables'
import { d1Of } from '@tests/helpers/sqlite-d1'

const limiter = vi.hoisted(() => ({ ip: '203.0.113.9' }))
vi.mock('@/middleware/rate-limiter', () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => next()
  return {
    loginRateLimiter: pass, loginAccountCeiling: pass, authRateLimiter: pass,
    rememberLoginIp: async () => undefined, getClientIP: () => limiter.ip
  }
})

const { default: auth } = await import('@/modules/auth/handlers/auth-main')
const { hashPassword } = await import('@/utils/auth')
const { processLineUnfollowEvent } = await import('@/modules/integrations/handlers/line-follow-handler')
const { ActivityService } = await import('@modules/activities')

const PASSWORD = 'Right#Password1'
let hash: string
beforeAll(async () => { hash = await hashPassword(PASSWORD) })

let db: Database.Database
const env = () => ({ DB: d1Of(db), JWT_SECRET: 'x'.repeat(32) })
const signIn = (email: string, password = 'Wrong#Password1', headers: Record<string, string> = {}) =>
  auth.request('/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'vitest', ...headers },
    body: JSON.stringify({ email, password })
  }, env())
const logged = () => (db.prepare('SELECT * FROM activities ORDER BY id').all() as Array<Record<string, any>>)
  .map(row => ({ ...row, details: JSON.parse(row.details) }) as Record<string, any>)

beforeEach(() => {
  limiter.ip = '203.0.113.9'
  db = new Database(':memory:')
  createTables(db, [schema.activities, schema.agents, schema.agentTeams, schema.customers])
  db.prepare("INSERT INTO agents (id, email, password_hash, display_name, role, is_active) VALUES ('system', 'system@internal', 'x', 'System', 'agent', 0), ('a1', 'amy@x.test', ?, 'Amy', 'agent', 1), ('a2', 'ben@x.test', ?, 'Ben', 'agent', 0)").run(hash, hash)
  db.exec("INSERT INTO customers (id, platform, platform_user_id, display_name) VALUES (7, 'line', 'U1234567890', 'Carol')")
})
afterEach(() => {
  vi.useRealTimers()
  db.close()
})

describe('failed sign-ins', () => {
  it('names the account, the reason and the origin, never what was typed', async () => {
    expect((await signIn('amy@x.test')).status).toBe(401)
    const rows = logged()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      user_id: 'system', user_role: 'system', action: 'user_login_failed', resource_type: 'user', resource_id: 'a1',
      ip_address: '203.0.113.9', user_agent: 'vitest',
      details: { targetName: 'Amy', reason: '密碼錯誤', failureCount: 1 }
    })
    expect(JSON.stringify(rows)).not.toContain('Wrong#Password1')
  })

  it('counts repeats from one address in one entry, and starts a new one after 15 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T01:00:00Z') })
    await signIn('amy@x.test')
    vi.setSystemTime(new Date('2026-12-24T01:14:00Z'))
    await signIn('amy@x.test')
    expect(logged()).toMatchObject([{ details: { failureCount: 2, lastAttemptAt: '2026-12-24T01:14:00.000Z' } }])

    vi.setSystemTime(new Date('2026-12-24T01:16:00Z'))
    await signIn('amy@x.test')
    expect(logged().map(r => r.details.failureCount)).toEqual([2, 1])
  })

  it('keeps accounts and addresses apart', async () => {
    await signIn('amy@x.test')
    await signIn('ben@x.test')
    limiter.ip = '203.0.113.10'
    await signIn('amy@x.test')
    expect(logged().map(r => [r.resource_id, r.ip_address, r.details.reason])).toEqual([
      ['a1', '203.0.113.9', '密碼錯誤'], ['a2', '203.0.113.9', '帳號已停用'], ['a1', '203.0.113.10', '密碼錯誤']
    ])
  })

  it('an unknown account shares one entry per address and is not stored: it may be a mistyped password', async () => {
    await signIn('My#Secret1')
    await signIn('nobody@x.test')
    const rows = logged()
    expect(rows).toMatchObject([{ resource_id: null, details: { reason: '帳號不存在', failureCount: 2 } }])
    expect(JSON.stringify(rows)).not.toMatch(/Secret|nobody/)
  })

  it('unknown accounts from many addresses cannot flood the table', async () => {
    const { logLoginFailure } = await import('@/modules/auth/services/login-failure-log')
    for (let i = 0; i < 60; i++) {
      await logLoginFailure(d1Of(db), { email: 'nobody@x.test', status: 'not_found', ip: `198.51.100.${i}`, userAgent: 'u'.repeat(5000) })
    }
    expect(logged()).toHaveLength(50)
    expect(logged()[0]!.user_agent).toHaveLength(300)
    await signIn('amy@x.test') // a real account is still recorded
    expect(logged()).toHaveLength(51)
  })

  it('a failing log does not change the answer', async () => {
    db.exec('DROP TABLE activities')
    expect((await signIn('amy@x.test')).status).toBe(401)
  })
})

describe('password as typed', () => {
  it('signs in with leading and trailing spaces, which count', async () => {
    db.prepare("UPDATE agents SET password_hash = ? WHERE id = 'a1'").run(await hashPassword('  spaced pass  '))
    expect((await signIn('amy@x.test', 'spaced pass')).status).toBe(401)
    const res = await auth.request('/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: ' amy@x.test ', password: '  spaced pass  ' })
    }, { ...env(), SESSIONS: { put: vi.fn() }, CACHE: { put: vi.fn() } })
    expect(res.status).toBe(200)
  })

  it('still rejects an empty password', async () => {
    expect((await signIn('amy@x.test', '')).status).toBe(400)
  })
})

describe('system-written activities', () => {
  it('a customer who unfollows is recorded by name', async () => {
    await processLineUnfollowEvent(env() as never, { type: 'unfollow', source: { type: 'user', userId: 'U1234567890' }, timestamp: 1 } as never)
    expect(logged()).toMatchObject([{
      user_id: 'system', action: 'customer_unfollowed', resource_type: 'customer', resource_id: '7', details: { customerName: 'Carol', platform: 'line' }
    }])
  })

  it("only the system actor may use the 'system' role", async () => {
    const entry = { userName: 'x', userRole: 'system', action: 'customer_followed', resourceType: 'customer' }
    expect(await new ActivityService(d1Of(db)).logActivity({ ...entry, userId: 'a1' })).toBeNull()
    expect(await new ActivityService(d1Of(db)).logActivity({ ...entry, userId: 'system' })).not.toBeNull()
  })
})
