import Database from 'better-sqlite3'
import { getTableColumns } from 'drizzle-orm'
import { conversations } from '@/db/schema'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Fake auth: caller is injected through the x-test-user header (D1-reloaded user shape).
vi.mock('@/middleware/auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/middleware/auth')>(),
  jwtAuth: async (c: any, next: any) => {
    const user = JSON.parse(c.req.header('x-test-user') ?? 'null')
    if (!user) return c.json({ error: 'unauthorized' }, 401)
    c.set('user', user)
    c.set('jwtPayload', { userId: user.id, role: user.role, allowedTeamIds: user.allowedTeamIds })
    return next()
  }
}))

import exportRoutes from '@/modules/messaging/handlers/messaging/routes/export'
import tagMainHandler from '@/modules/tags/handlers/tag-main'
import customerHandler from '@/modules/customer/handlers/customer-main'

let sqlite: Database.Database

// Minimal D1 shim over better-sqlite3 (enough for drizzle-orm/d1).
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
const hdr = (u: object) => ({ 'x-test-user': JSON.stringify(u) })

function app() {
  const a = new Hono<any>()
  a.route('/api/messages', exportRoutes)
  a.route('/api/tags', tagMainHandler)
  a.route('/api/customers', customerHandler)
  return a
}

beforeEach(() => {
  sqlite = new Database(':memory:')
  // Customer details select every conversation column through Drizzle.
  const conversationColumns = Object.values(getTableColumns(conversations))
    .map(column => column.name)
    .join(', ')
  sqlite.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, platform TEXT, platform_user_id TEXT, display_name TEXT, custom_name TEXT,
      avatar_url TEXT, email TEXT, phone TEXT, metadata TEXT, created_at TEXT, updated_at TEXT,
      source_team_id INTEGER, deleted_at TEXT);
    CREATE TABLE conversations (${conversationColumns});
    CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT, is_recalled INTEGER DEFAULT 0, content TEXT,
      created_at TEXT, agent_sender_id TEXT, customer_sender_id INTEGER, sender_type TEXT, sender_name TEXT,
      message_type TEXT, sent_at TEXT, delivery_status TEXT, metadata TEXT);
    CREATE TABLE agents (id TEXT PRIMARY KEY, display_name TEXT, role TEXT, is_active INTEGER);
    CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT, color TEXT, description TEXT,
      team_id INTEGER, is_active INTEGER DEFAULT 1, deleted_at TEXT);
    CREATE TABLE customer_tags (customer_id INTEGER, tag_id INTEGER, assigned_at TEXT, assigned_by TEXT);
    INSERT INTO customers (id, platform, platform_user_id, display_name, source_team_id) VALUES (1,'line','U1','Mine',1),(2,'line','U2','Foreign',2);
    INSERT INTO conversations (id, customer_id, status, assigned_team_id) VALUES ('c1',1,'active',1),('c2',2,'active',2);
    INSERT INTO messages (id, conversation_id, content, sender_type, message_type) VALUES ('m1','c1','mine','customer','text'),('m2','c2','secret','customer','text');
    INSERT INTO tags (id, name) VALUES (5,'vip');
    INSERT INTO customer_tags VALUES (1,5,'2026-01-01',NULL),(2,5,'2026-01-01',NULL);
  `)
})

const env = () => ({ DB: d1() })
const get = (path: string, user: object) => app().request(path, { headers: hdr(user) }, env())

describe('F03 export visibility', () => {
  it('agent export excludes foreign-team messages, admin sees all', async () => {
    const agentRes = await (await get('/api/messages/export', agent1)).json() as any
    expect(agentRes.data.messages.map((m: any) => m.id)).toEqual(['m1'])
    const adminRes = await (await get('/api/messages/export', admin)).json() as any
    expect(adminRes.data.messages).toHaveLength(2)
  })
  it('agent cannot target a foreign conversation', async () => {
    const res = await (await get('/api/messages/export?conversationId=c2', agent1)).json() as any
    expect(res.data.messages).toHaveLength(0)
  })
})

describe('F19 tag listings', () => {
  it('agent sees only own-team customers/conversations through a tag', async () => {
    const cust = await (await get('/api/tags/5/customers', agent1)).json() as any
    expect(cust.data.customers.map((x: any) => x.id)).toEqual([1])
    expect(cust.data.pagination.total).toBe(1)
    const conv = await (await get('/api/tags/5/conversations', agent1)).json() as any
    expect(conv.data.conversations.map((x: any) => x.id)).toEqual(['c1'])
    expect(conv.data.pagination.total).toBe(1)
  })
  it('admin sees all', async () => {
    const cust = await (await get('/api/tags/5/customers', admin)).json() as any
    expect(cust.data.pagination.total).toBe(2)
  })
})

describe('F10/F20 customer details and tags', () => {
  it.each([
    { user: agent1, team: null, status: 200 },
    { user: agent1, team: 0, status: 404 },
    { user: agent1, team: 1, status: 200 },
    { user: agent1, team: 2, status: 404 },
    { user: admin, team: null, status: 200 },
    { user: admin, team: 2, status: 200 }
  ])('$user.role reading source team $team gets $status', async ({ user, team, status }) => {
    sqlite.prepare('UPDATE customers SET source_team_id = ? WHERE id = 1').run(team)
    sqlite.prepare("UPDATE conversations SET assigned_team_id = ? WHERE id = 'c1'").run(team)
    expect.soft((await get('/api/customers/1', user)).status).toBe(status)
    expect.soft((await get('/api/customers/1/tags', user)).status).toBe(status)
  })

  it('lets the team a conversation was transferred to read the customer and its tags', async () => {
    sqlite.prepare('UPDATE customers SET source_team_id = 2 WHERE id = 1').run()
    expect((await get('/api/customers/1', agent1)).status).toBe(200)
    expect((await get('/api/customers/1/tags', agent1)).status).toBe(200)
  })

  it('returns 404 for foreign customer tag writes', async () => {
    const put = await app().request('/api/customers/2/tags', {
      method: 'PUT', headers: { ...hdr(agent1), 'content-type': 'application/json' }, body: JSON.stringify({ tagIds: [5] })
    }, env())
    expect(put.status).toBe(404)
  })
})
