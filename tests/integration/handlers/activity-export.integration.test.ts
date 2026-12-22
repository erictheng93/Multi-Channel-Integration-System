// GET /api/activities/export against real SQL; jwtAuth is replaced by a header-driven identity.

import Database from 'better-sqlite3'
import { Hono } from 'hono'
import type { Context, Next } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { d1Of } from '../../helpers/sqlite-d1'

vi.mock('@/middleware/auth', () => ({
  jwtAuth: async (c: Context, next: Next) => {
    const role = c.req.header('X-Role')
    if (!role) return c.json({ error: 'Unauthorized' }, 401)
    c.set('jwtPayload' as never, { userId: c.req.header('X-User'), role } as never)
    return next()
  }
}))

import { activityHandler } from '@/modules/activities/handlers/activity'

describe('GET /api/activities/export', () => {
  let sqlite: Database.Database
  const app = new Hono()
  app.route('/api/activities', activityHandler)

  const get = (query: string, user = 'admin-1', role = 'admin') =>
    app.request(`/api/activities/export${query}`, { headers: { 'X-User': user, 'X-Role': role } }, { DB: d1Of(sqlite) })

  beforeEach(() => {
    sqlite = new Database(':memory:')
    sqlite.exec(`CREATE TABLE activities (
      id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, user_name TEXT NOT NULL, user_role TEXT NOT NULL,
      action TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT, details TEXT,
      ip_address TEXT, user_agent TEXT, created_at TEXT
    )`)
    const insert = sqlite.prepare('INSERT INTO activities VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    insert.run(1, 'admin-1', '管理員', 'admin', 'team_create', 'team', '3', '{"teamName":"A, \\"B\\""}', '1.1.1.1', 'UA', '2026-05-01T00:00:00.000Z')
    insert.run(2, 'agent-1', '=cmd()', 'agent', 'user_login', 'user', 'agent-1', null, null, null, '2026-05-02T00:00:00.000Z')
  })

  afterEach(() => sqlite.close())

  it('returns every matching row as a CSV Excel can read, newest first', async () => {
    const res = await get('')

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toContain('text/csv')
    const bytes = new Uint8Array(await res.clone().arrayBuffer())
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const lines = (await res.text()).replace(/^\uFEFF/, '').split('\n')
    expect(lines).toEqual([
      'ID,Created At,User ID,User Name,User Role,Action,Resource Type,Resource ID,IP Address,User Agent,Details',
      `2,"2026-05-02T00:00:00.000Z","agent-1","'=cmd()","agent","user_login","user","agent-1",,,`,
      '1,"2026-05-01T00:00:00.000Z","admin-1","管理員","admin","team_create","team","3","1.1.1.1","UA","{""teamName"":""A, \\""B\\""""}"'
    ])
  })

  it('applies the list filters', async () => {
    const text = await (await get('?action=team_create')).text()
    expect(text).toContain('team_create')
    expect(text).not.toContain('user_login')
  })

  it('limits a non-admin to their own rows even when another userId is requested', async () => {
    const text = await (await get('?userId=admin-1', 'agent-1', 'agent')).text()
    expect(text).toContain('user_login')
    expect(text).not.toContain('team_create')
  })

  it('rejects an invalid date instead of exporting everything', async () => {
    expect((await get('?startDate=nonsense')).status).toBe(422)
  })

  it('refuses to export a silently truncated log', async () => {
    sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 3 UNION ALL SELECT i + 1 FROM n WHERE i < 5001)
      INSERT INTO activities (id, user_id, user_name, user_role, action, resource_type, created_at)
      SELECT i, 'admin-1', 'A', 'admin', 'user_login', 'user', '2026-05-03T00:00:00.000Z' FROM n`)
    const res = await get('')
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toMatchObject({ code: 'EXPORT_TOO_LARGE' })
  })
})
