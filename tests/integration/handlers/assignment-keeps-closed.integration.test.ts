// Assign / transfer / unassign / bulk assign never reopen a closed conversation
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import * as schema from '@/db/schema'
import { createTables } from '@tests/helpers/drizzle-tables'
import { d1Of } from '@tests/helpers/sqlite-d1'

const broadcast = vi.hoisted(() => ({ broadcastConversationEvent: vi.fn(), broadcastConversationTransferred: vi.fn() }))
vi.mock('@/services/websocket-broadcast-service', () => ({
  WebSocketBroadcastService: class {
    broadcastConversationEvent = broadcast.broadcastConversationEvent
    broadcastConversationTransferred = broadcast.broadcastConversationTransferred
  }
}))
vi.mock('@/middleware/auth', () => ({
  jwtAuth: async (c: any, next: any) => { c.set('user', { id: 'admin-1', role: 'admin', displayName: 'Admin' }); await next() }
}))
vi.mock('@/services/permission-service', () => ({ PermissionService: { checkPermission: async () => true } }))
vi.mock('@/services/websocket-access-revocation', () => ({ revalidateWebSocketAccess: vi.fn() }))

const { default: assignment } = await import('@/modules/conversations/handlers/conversation-assignment')
const { default: bulk } = await import('@/modules/conversations/handlers/conversation-bulk')
const { RestoreRegistry } = await import('@/modules/activities/services/restore-registry')

let db: Database.Database
const post = (app: typeof assignment, path: string, body: unknown) => app.request(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
}, { DB: d1Of(db) })
const conversation = (id: string) =>
  db.prepare('SELECT status, closed_at, assigned_team_id FROM conversations WHERE id = ?').get(id) as Record<string, unknown>
const logged = () => JSON.parse((db.prepare('SELECT details FROM activities ORDER BY id DESC').get() as { details: string }).details)

beforeEach(() => {
  vi.clearAllMocks()
  db = new Database(':memory:')
  createTables(db, [schema.activities, schema.conversations, schema.conversationTransfers, schema.customers, schema.teams])
  db.exec(`
    INSERT INTO teams (id, name, is_active) VALUES (1, 'One', 1), (2, 'Two', 1);
    INSERT INTO conversations (id, customer_id, status, assigned_team_id, closed_at) VALUES
      ('closed-1', 1, 'closed', 1, '2026-01-01T00:00:00.000Z'), ('open-1', 1, 'active', 1, NULL);
  `)
})

const actions: Array<[string, unknown, number | null, string]> = [
  ['assign', { teamId: 2 }, 2, 'assigned'],
  ['transfer', { fromTeamId: 1, toTeamId: 2 }, 2, 'active'],
  ['unassign', {}, null, 'active']
]

describe.each(actions)('POST /:id/%s', (action, body, team, openStatus) => {
  it('keeps a closed conversation closed and says so in the log and the broadcast', async () => {
    const res = await post(assignment, `/closed-1/${action}`, body)

    expect(res.status).toBe(200)
    expect(conversation('closed-1')).toEqual({ status: 'closed', closed_at: '2026-01-01T00:00:00.000Z', assigned_team_id: team })
    expect(logged().newState.status).toBe('closed')
    expect(logged().previousState).not.toHaveProperty('status')
    const [data] = action === 'transfer'
      ? [broadcast.broadcastConversationTransferred.mock.calls[0]![0].conversation]
      : [broadcast.broadcastConversationEvent.mock.calls[0]![0].data]
    expect(data.status).toBe('closed')

    // Undo puts the assignment back without reopening
    const statement = RestoreRegistry[`conversation.${action}`]!.buildMutation(d1Of(db), logged().previousState) as D1PreparedStatement
    await statement.run()
    expect(conversation('closed-1')).toMatchObject({ status: 'closed', assigned_team_id: 1 })
  })

  it('changes an open conversation as before', async () => {
    await post(assignment, `/open-1/${action}`, body)

    expect(conversation('open-1')).toMatchObject({ status: openStatus, assigned_team_id: team })
    expect(logged().newState.status).toBe(openStatus)
    expect(logged().previousState.status).toBe('active')
  })
})

describe('POST /bulk assign', () => {
  it('keeps closed conversations closed and reports each real status', async () => {
    const res = await post(bulk, '/bulk', { operation: 'assign', conversationIds: ['closed-1', 'open-1'], data: { teamId: 2 } })
    const json = await res.json() as { data: { statuses: Record<string, string>; affectedCount: number } }

    expect(json.data).toMatchObject({ statuses: { 'closed-1': 'closed', 'open-1': 'assigned' }, affectedCount: 2 })
    expect(conversation('closed-1')).toMatchObject({ status: 'closed', assigned_team_id: 2 })
  })
})
