// The restore endpoint against real SQL and the real broadcast service; only the Durable Objects are stubbed.

import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import activityRestoreHandler from '@/modules/activities/handlers/activity-restore'
import { d1Of } from '../../helpers/sqlite-d1'

const OLD = '2026-05-01T00:00:00.000Z'
const NEW = '2026-05-02T00:00:00.000Z'
const ADMIN = { 'X-Test-User': JSON.stringify({ id: 'admin-1', role: 'admin', name: 'Admin' }) }

interface DoRequest { path: string; id: string; body: Record<string, unknown> }

function recordingNamespace(log: DoRequest[]) {
  return {
    idFromName: (name: string) => name,
    get: (id: string) => ({
      fetch: async (input: Request | string, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init)
        log.push({ path: new URL(request.url).pathname, id, body: await request.json() as Record<string, unknown> })
        return Response.json({ success: true })
      }
    })
  }
}

describe('POST /api/activities/:id/restore (real SQL)', () => {
  let sqlite: Database.Database
  let broadcasts: DoRequest[]
  let evictions: DoRequest[]
  let env: Record<string, unknown>
  const app = new Hono()
  app.route('/api/activities/:id/restore', activityRestoreHandler)

  function seedActivity(resourceType: string, resourceId: string, restoreHandler: string, previousState: object, newState: object): number {
    const details = {
      reversible: true, restoreHandler, previousState, newState,
      restorePolicy: { expiresAt: new Date(Date.now() + 3_600_000).toISOString(), requiresAdmin: false },
      restoredByActivityId: null
    }
    return Number(sqlite.prepare(
      `INSERT INTO activities (user_id, user_name, user_role, action, resource_type, resource_id, details, created_at)
       VALUES ('admin-1', 'Admin', 'admin', 'x', ?, ?, ?, ?)`
    ).run(resourceType, resourceId, JSON.stringify(details), NEW).lastInsertRowid)
  }

  const slotOf = (id: number) => (sqlite.prepare(
    `SELECT json_extract(details, '$.restoredByActivityId') AS slot FROM activities WHERE id = ?`
  ).get(id) as { slot: number | null }).slot

  const restore = (id: number) => app.request(`/api/activities/${id}/restore`, { method: 'POST', headers: ADMIN }, env)

  const eventsOf = (type: string) => broadcasts
    .map(b => ({ path: b.path, event: b.body.event as { id?: string; type?: string; data?: Record<string, unknown> } }))
    .filter(b => b.event?.type === type)

  beforeEach(() => {
    sqlite = new Database(':memory:')
    sqlite.exec(`
      CREATE TABLE activities (
        id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, user_name TEXT NOT NULL, user_role TEXT NOT NULL,
        action TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT, details TEXT,
        ip_address TEXT, user_agent TEXT, created_at TEXT
      );
      CREATE TABLE teams (
        id INTEGER PRIMARY KEY, name TEXT, description TEXT, qr_code TEXT, is_active INTEGER,
        created_at TEXT, updated_at TEXT, deleted_at TEXT
      );
      CREATE TABLE conversations (id TEXT PRIMARY KEY, assigned_team_id INTEGER, status TEXT, updated_at TEXT);
      CREATE TABLE customers (id INTEGER PRIMARY KEY, display_name TEXT, custom_name TEXT, updated_at TEXT);
      INSERT INTO teams VALUES (1, 'Renamed', NULL, NULL, 1, '${OLD}', '${NEW}', NULL), (2, 'Team Two', NULL, NULL, 1, '${OLD}', '${OLD}', NULL);
      INSERT INTO conversations VALUES ('conv-1', 2, 'active', '${NEW}');
      INSERT INTO customers VALUES (7, 'LINE Name', 'New nick', '${NEW}');
    `)
    broadcasts = []
    evictions = []
    env = {
      DB: d1Of(sqlite),
      ENVIRONMENT: 'test',
      MESSAGE_BROADCASTER: recordingNamespace(broadcasts),
      CONVERSATION_ROOM: recordingNamespace(evictions)
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    sqlite.close()
  })

  it('restores a team edit whose recorded state carries created_at', async () => {
    const before = { id: 1, name: 'Original', description: null, qr_code: null, is_active: 1, created_at: OLD, updated_at: OLD, deleted_at: null }
    const id = seedActivity('team', '1', 'team.update', before, { ...before, name: 'Renamed', updated_at: NEW })

    const res = await restore(id)

    expect(res.status).toBe(200)
    expect(sqlite.prepare('SELECT * FROM teams WHERE id = 1').get()).toEqual(before)
  })

  it('points the restored activity at the restore log row', async () => {
    const id = seedActivity('conversation', 'conv-1', 'conversation.transfer',
      { id: 'conv-1', assigned_team_id: 1, status: 'assigned', updated_at: OLD },
      { id: 'conv-1', assigned_team_id: 2, status: 'active', updated_at: NEW })

    const body = await (await restore(id)).json() as { data: { restoredByActivityId: number } }

    const log = sqlite.prepare("SELECT id FROM activities WHERE action = 'conversation_restore'").get() as { id: number }
    expect(slotOf(id)).toBe(log.id)
    expect(body.data.restoredByActivityId).toBe(log.id)
  })

  it('does not leave the activity in progress when its recorded state cannot be applied', async () => {
    const id = seedActivity('team', '1', 'team.update', { id: 1, no_such_column: 'x' }, { id: 1 })

    const res = await restore(id)

    expect(res.status).toBe(422)
    await expect(res.json()).resolves.toMatchObject({ code: 'INVALID_RESTORE_STATE' })
    expect(slotOf(id)).toBeNull()
  })

  it('tells clients a resource was restored with a deliverable event', async () => {
    const id = seedActivity('customer', '7', 'customer.update',
      { id: 7, custom_name: 'Old nick', updated_at: OLD }, { id: 7, custom_name: 'New nick', updated_at: NEW })

    await restore(id)

    const [sent] = eventsOf('resource.restored')
    expect(sent?.path).toBe('/broadcast-global')
    expect(sent?.event).toMatchObject({ id: expect.any(String), data: { resourceType: 'customer', resourceId: '7' } })
    expect(eventsOf('customer_updated')[0]?.event.data).toMatchObject({ customerId: 7, customName: 'Old nick', platformName: 'LINE Name' })
  })

  it('re-checks socket access and announces the team when an assignment is restored', async () => {
    const id = seedActivity('conversation', 'conv-1', 'conversation.transfer',
      { id: 'conv-1', assigned_team_id: 1, status: 'assigned', updated_at: OLD },
      { id: 'conv-1', assigned_team_id: 2, status: 'active', updated_at: NEW })

    await restore(id)

    expect(evictions).toEqual([expect.objectContaining({ path: '/evict', id: 'conv-1' })])
    expect(eventsOf('conversation_assigned')[0]?.event.data).toMatchObject({
      assignedTeamId: 1, assignedTeamName: 'Renamed', status: 'assigned'
    })
  })

  it('announces an unassignment when the conversation had no team before', async () => {
    const id = seedActivity('conversation', 'conv-1', 'conversation.assign',
      { id: 'conv-1', assigned_team_id: null, status: 'active', updated_at: OLD },
      { id: 'conv-1', assigned_team_id: 2, status: 'active', updated_at: NEW })

    await restore(id)

    expect(evictions).toHaveLength(1)
    expect(eventsOf('conversation_unassigned')[0]?.event.data).toMatchObject({ previousTeamId: 2 })
  })

  it('still succeeds when the broadcast fails', async () => {
    env.MESSAGE_BROADCASTER = { idFromName: () => { throw new Error('DO down') } }
    const id = seedActivity('conversation', 'conv-1', 'conversation.transfer',
      { id: 'conv-1', assigned_team_id: 1, status: 'assigned', updated_at: OLD },
      { id: 'conv-1', assigned_team_id: 2, status: 'active', updated_at: NEW })

    expect((await restore(id)).status).toBe(200)
  })
})
