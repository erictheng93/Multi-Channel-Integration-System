import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Fake auth: caller injected via x-test-user (D1-reloaded user shape).
const fakeAuth = async (c: any, next: any) => {
  const user = JSON.parse(c.req.header('x-test-user') ?? 'null')
  if (!user) return c.json({ error: 'unauthorized' }, 401)
  c.set('user', user)
  c.set('jwtPayload', { userId: user.id, role: user.role, allowedTeamIds: user.allowedTeamIds })
  return next()
}
vi.mock('@/middleware/auth', () => ({ jwtAuth: (c: any, n: any) => fakeAuth(c, n) }))

const notifySvc = vi.hoisted(() => ({ notifyNewMessage: vi.fn(async () => 'n1'), notifyConversationAssigned: vi.fn(async () => 'n2') }))
vi.mock('@modules/notifications/services/notification-service', () => ({
  NotificationService: class { notifyNewMessage = notifySvc.notifyNewMessage; notifyConversationAssigned = notifySvc.notifyConversationAssigned }
}))

import notificationRouter from '@/modules/notifications/handlers/notification-router'

let sqlite: Database.Database
function d1(): D1Database {
  const prepare = (query: string) => {
    let params: unknown[] = []
    const stmt = {
      bind: (...p: unknown[]) => { params = p; return stmt },
      all: async () => ({ results: sqlite.prepare(query).all(...params), success: true, meta: {} }),
      first: async () => sqlite.prepare(query).get(...params) ?? null,
      run: async () => { sqlite.prepare(query).run(...params); return { success: true, meta: {} } },
      raw: async () => sqlite.prepare(query).raw().all(...params)
    }
    return stmt
  }
  return { prepare, batch: async (s: any[]) => Promise.all(s.map((x) => x.all())) } as unknown as D1Database
}

const agent1 = { id: 'a1', role: 'agent', allowedTeamIds: [1] }
const admin = { id: 'ad', role: 'admin', allowedTeamIds: [] }
const hdr = (u: object) => ({ 'x-test-user': JSON.stringify(u), 'content-type': 'application/json' })

function app() {
  const a = new Hono<any>()
  a.route('/api/notifications', notificationRouter)
  return a
}
const env = () => ({ DB: d1(), CACHE: { get: async () => null, put: async () => undefined } })
const call = (path: string, user: object, init: RequestInit = {}) =>
  app().request(path, { ...init, headers: { ...hdr(user), ...(init.headers ?? {}) } }, env())
const post = (path: string, user: object, body: object) => call(path, user, { method: 'POST', body: JSON.stringify(body) })

beforeEach(() => {
  notifySvc.notifyNewMessage.mockClear(); notifySvc.notifyConversationAssigned.mockClear()
  sqlite = new Database(':memory:')
  sqlite.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, platform TEXT, platform_user_id TEXT, display_name TEXT, custom_name TEXT, deleted_at TEXT);
    CREATE TABLE agents (id TEXT PRIMARY KEY, display_name TEXT);
    CREATE TABLE conversations (id TEXT PRIMARY KEY, customer_id INTEGER, status TEXT, assigned_team_id INTEGER, deleted_at TEXT);
    CREATE TABLE customer_feedback (id TEXT PRIMARY KEY, conversation_id TEXT, customer_id INTEGER, agent_id TEXT, rating INTEGER,
      comment TEXT, feedback_type TEXT, metadata TEXT, created_at TEXT, updated_at TEXT);
    INSERT INTO customers (id, display_name) VALUES (1,'Mine'),(2,'Foreign'),(3,'Pool');
    INSERT INTO agents (id, display_name) VALUES ('a1','A1'),('a2','A2');
    INSERT INTO conversations (id, customer_id, assigned_team_id) VALUES ('c1',1,1),('c2',2,2),('c3',3,NULL);
    INSERT INTO customer_feedback VALUES ('f1','c1',1,'a1',5,'mine','satisfaction',NULL,'2026-01-01','2026-01-01'),
      ('f2','c2',2,'a2',1,'SECRET','satisfaction',NULL,'2026-01-02','2026-01-02');
  `)
})

describe('F22 notifications', () => {
  const nm = { userId: 'a2', conversationId: 'c1', senderName: 'x', content: 'y' }
  const ca = { userId: 'a2', conversationId: 'c1', customerName: 'x', assignedBy: 'Admin' }
  it('agent cannot notify another user', async () => {
    expect((await post('/api/notifications/new-message', agent1, nm)).status).toBe(403)
    expect((await post('/api/notifications/conversation-assigned', agent1, ca)).status).toBe(403)
    expect(notifySvc.notifyNewMessage).not.toHaveBeenCalled()
    expect(notifySvc.notifyConversationAssigned).not.toHaveBeenCalled()
  })
  it('self and admin are allowed', async () => {
    expect((await post('/api/notifications/new-message', agent1, { ...nm, userId: 'a1' })).status).toBe(200)
    expect((await post('/api/notifications/conversation-assigned', admin, ca)).status).toBe(200)
  })
})
