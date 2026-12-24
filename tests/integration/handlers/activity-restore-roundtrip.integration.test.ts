// Every restorable operation, end to end: do it through its real endpoint, restore the activity it
// logged through the real restore endpoint, and compare the whole database with how it was before.
// Only auth, the channel service, Durable Objects and KV are stubbed.

import Database from 'better-sqlite3'
import { Hono, type Context, type Next } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '@/db/schema'
import { createTables } from '../../helpers/drizzle-tables'
import { d1Of } from '../../helpers/sqlite-d1'

const T0 = '2026-01-01T00:00:00.000Z'
const ADMIN = { id: 'admin-1', userId: 'admin-1', role: 'admin', displayName: 'Boss', username: 'boss', email: 'boss@x', primaryTeamId: 1, allowedTeamIds: [1, 2], teamRoles: {} }

const stubs = vi.hoisted(() => ({
  user: {} as Record<string, unknown>,
  events: [] as Array<{ method: string; event: Record<string, any> }>,
  revalidated: [] as string[],
  env: {} as Record<string, any>
}))

const signIn = (c: Context, next: Next) => {
  c.set('user' as never, stubs.user as never)
  c.set('jwtPayload' as never, stubs.user as never)
  return next()
}
const pass = () => (_c: Context, next: Next) => next()

vi.mock('@/middleware/auth', async (original) => ({
  ...(await original<object>()),
  jwtAuth: (c: Context, next: Next) => signIn(c, next),
  requireAdmin: () => pass(), requireRole: () => pass(), requireManagerOrAdmin: () => pass(), requireTeamRole: () => pass()
}))
vi.mock('@/services/websocket-access-revocation', () => ({
  revokeUserWebSocketSessions: async () => undefined,
  revalidateWebSocketAccess: async (_env: unknown, type: string, id: string) => { stubs.revalidated.push(`${type}:${id}`) }
}))
vi.mock('@/services/websocket-broadcast-service', () => ({
  WebSocketBroadcastService: class {
    constructor() {
      return new Proxy(this, {
        get: (_t, method) => async (event: Record<string, any>) => { stubs.events.push({ method: String(method), event }); return true }
      })
    }
  }
}))
vi.mock('@/utils/notification-trigger', async (original) => Object.fromEntries(
  Object.keys(await original<object>()).map(name => [name, async () => undefined])
))
vi.mock('@modules/integrations/services/channel-service', () => ({
  ChannelService: class {
    row = (id: number) => {
      const row = stubs.env.sqlite.prepare('SELECT * FROM channel_integrations WHERE id = ?').get(id)
      return row && {
        id: row.id, teamId: row.team_id, platform: row.platform, isActive: !!row.is_active,
        config: row.config, configMetadata: row.config_metadata, credentials: row.credentials
      }
    }
    getChannel = async (id: number) => this.row(id)
    createChannel = async (req: Record<string, any>) => {
      const { lastInsertRowid } = stubs.env.sqlite.prepare(
        "INSERT INTO channel_integrations (team_id, platform, config, is_active) VALUES (?, ?, '{}', 1)"
      ).run(req.teamId, req.platform)
      return { success: true, data: this.row(Number(lastInsertRowid)), webhookUrl: 'https://x' }
    }
    updateChannel = async (req: Record<string, any>) => {
      const before = this.row(req.channelId)
      stubs.env.sqlite.prepare('UPDATE channel_integrations SET is_active = ?, config = ?, config_metadata = ? WHERE id = ?').run(
        (req.isActive ?? before.isActive) ? 1 : 0,
        req.lineConfig?.channelId ? JSON.stringify({ channelId: req.lineConfig.channelId }) : before.config,
        req.configMetadata ? JSON.stringify(req.configMetadata) : before.configMetadata, req.channelId)
      return { success: true, data: this.row(req.channelId) }
    }
    deactivateChannel = async (id: number) => {
      stubs.env.sqlite.prepare('UPDATE channel_integrations SET is_active = 0 WHERE id = ?').run(id)
      return true
    }
  }
}))

const { default: channels } = await import('@/modules/integrations/handlers/channel-handler')
const { default: rules } = await import('@/modules/auto-reply/handlers/auto-reply-rules')
const { default: schedules } = await import('@/modules/auto-reply/handlers/auto-reply-schedules')
const { updateSettings } = await import('@/modules/system/handlers/system-settings')
const { customerTagsHandler } = await import('@/modules/customer/handlers/customer-tags')
const { default: customers } = await import('@/modules/customer/handlers/customer-main')
const { requireIntId } = await import('@/middleware/param-validator')
const { default: members } = await import('@/modules/teams/handlers/members')
const { default: agentTeams } = await import('@/modules/teams/handlers/agent-teams')
const { default: teamMembers } = await import('@/modules/teams/handlers/team-members')
const { default: teams } = await import('@/modules/teams/handlers/team-crud')
const { tagHandler } = await import('@/modules/tags/services/tag-service')
const { default: assignment } = await import('@/modules/conversations/handlers/conversation-assignment')
const { default: bulk } = await import('@/modules/conversations/handlers/conversation-bulk')
const { default: messages } = await import('@/modules/conversations/handlers/conversation-messages')
const { default: password } = await import('@/modules/teams/handlers/password')
const { default: restoreHandler } = await import('@/modules/activities/handlers/activity-restore')

describe('restore round trip', () => {
  let db: Database.Database
  const app = new Hono()
  app.use('*', signIn)
  app.route('/channels', channels)
  app.route('/rules', rules)
  app.route('/schedules', schedules)
  app.route('/customers', customers)
  app.route('/members', members)
  app.route('/members', password)
  app.route('/agent-teams', agentTeams)
  app.route('/teams', teamMembers)
  app.route('/teams', teams)
  app.route('/conversations', bulk)
  app.route('/conversations', assignment)
  app.route('/conversations', messages)
  app.put('/settings', updateSettings as never)
  app.put('/customer-tags/:customerId', requireIntId('customerId') as never, customerTagsHandler.setCustomerTags as never)
  app.post('/tags', tagHandler.create as never)
  app.put('/tags/:id', tagHandler.update as never)
  app.delete('/tags/:id', tagHandler.delete as never)
  app.route('/activities/:id/restore', restoreHandler)

  const waits: Promise<unknown>[] = []
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method, headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }, stubs.env, { waitUntil: (p: Promise<unknown>) => { waits.push(p) }, passThroughOnException: () => undefined } as never)
    await Promise.all(waits.splice(0))
    return res
  }

  const TABLES = [
    'agents', 'agent_teams', 'teams', 'customers', 'customer_tags', 'tags', 'system_settings', 'conversations', 'messages',
    'channel_integrations', 'auto_reply_rules', 'auto_reply_conditions', 'auto_reply_actions', 'auto_reply_schedules'
  ]
  /** All data except bookkeeping: timestamps of the write itself and surrogate ids of rows that are replaced as a set. */
  const snapshot = () => Object.fromEntries(TABLES.map(table => [table,
    (db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>)
      .map(({ updated_at: _u, ...row }) => {
        if (['agent_teams', 'auto_reply_conditions', 'auto_reply_actions', 'auto_reply_schedules'].includes(table)) {
          delete row.id
          delete row.created_at
        }
        return row
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  ]))

  const lastActivity = () => {
    const row = db.prepare('SELECT * FROM activities ORDER BY id DESC LIMIT 1').get() as Record<string, any>
    return { ...row, details: JSON.parse(row.details) } as Record<string, any>
  }
  const restore = (id: number, body: object = {}) => send('POST', `/activities/${id}/restore`, body)

  async function roundTrip(operation: () => Promise<Response>, undone = snapshot()) {
    const res = await operation()
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    expect(snapshot()).not.toEqual(undone)
    const activity = lastActivity()
    expect(activity.details).toMatchObject({ reversible: true })

    stubs.events.length = 0
    stubs.revalidated.length = 0
    const restored = await restore(activity.id)
    expect(restored.status, await restored.clone().text()).toBe(200)
    expect(snapshot()).toEqual(undone)
    return activity
  }

  beforeEach(() => {
    db = new Database(':memory:')
    createTables(db, [
      schema.activities, schema.agents, schema.agentTeams, schema.teams, schema.customers, schema.customerTags, schema.tags,
      schema.systemSettings, schema.conversations, schema.messages, schema.channelIntegrations, schema.autoReplyRules,
      schema.autoReplyConditions, schema.autoReplyActions, schema.autoReplySchedules, schema.conversationTransfers,
      schema.notifications, schema.conversationTags, schema.fileAttachments
    ])
    db.exec(`
      CREATE INDEX idx_messages_conv_sender_deleted_created ON messages (conversation_id, sender_type, deleted_at, created_at);
      INSERT INTO agents (id, email, password_hash, display_name, role, is_active, created_at) VALUES
        ('admin-1', 'boss@x', 'H', 'Boss', 'admin', 1, '${T0}'), ('a1', 'a1@x', 'H', 'Amy', 'agent', 1, '${T0}'),
        ('a2', 'a2@x', 'H', 'Bob', 'agent', 1, '${T0}'), ('system', 's@x', 'H', 'System', 'agent', 0, '${T0}');
      INSERT INTO teams (id, name, is_active, created_at, updated_at) VALUES (1, 'Sales', 1, '${T0}', '${T0}'), (2, 'Support', 1, '${T0}', '${T0}'), (3, 'Ops', 1, '${T0}', '${T0}');
      INSERT INTO agent_teams (agent_id, team_id, role_in_team, is_primary, joined_at) VALUES
        ('a1', 1, 'lead', 1, '${T0}'), ('a1', 2, 'member', 0, '${T0}'), ('a2', 1, 'member', 1, '${T0}');
      INSERT INTO customers (id, platform, platform_user_id, display_name, custom_name, created_at, updated_at) VALUES (7, 'line', 'U7', 'Carol', 'CC', '${T0}', '${T0}');
      INSERT INTO tags (id, name, color, is_active, created_by, created_at, updated_at) VALUES (1, 'VIP', '#3B82F6', 1, 'admin-1', '${T0}', '${T0}'), (2, 'New', '#3B82F6', 1, 'admin-1', '${T0}', '${T0}');
      INSERT INTO customer_tags (customer_id, tag_id, assigned_by, assigned_at) VALUES (7, 1, 'a1', '${T0}');
      INSERT INTO system_settings (key, value, created_at) VALUES ('general.timezone', 'Asia/Tokyo', '${T0}'), ('advanced.recallWindowSeconds', '0', '${T0}');
      INSERT INTO conversations (id, customer_id, status, assigned_team_id, unread_floor_at, awaiting_since, created_at, updated_at) VALUES
        ('c1', 7, 'assigned', 1, '2026-01-02T00:00:00.000Z', '2026-01-03T00:00:00.000Z', '${T0}', '${T0}'), ('c2', 7, 'active', NULL, NULL, NULL, '${T0}', '${T0}');
      INSERT INTO messages (id, conversation_id, sender_type, customer_sender_id, content, message_type, is_recalled, is_sent, created_at) VALUES
        ('m1', 'c1', 'customer', 7, 'question', 'text', 0, 1, '2026-01-03T00:00:00.000Z');
      INSERT INTO messages (id, conversation_id, sender_type, agent_sender_id, content, message_type, is_recalled, is_sent, created_at) VALUES
        ('m0', 'c1', 'agent', 'a1', 'original', 'text', 0, 1, '2026-01-01T12:00:00.000Z');
      INSERT INTO channel_integrations (id, team_id, platform, config, credentials, config_metadata, is_active, created_at) VALUES
        (5, 1, 'line', '{"channelId":"100"}', 'ENCRYPTED', '{"name":"Main OA"}', 1, '${T0}');
      INSERT INTO auto_reply_rules (id, team_id, name, trigger_type, priority, is_active, allow_push_fallback, created_by, created_at) VALUES (1, 1, 'Hours', 'keyword', 100, 1, 0, 'admin-1', '${T0}');
      INSERT INTO auto_reply_conditions (rule_id, condition_type, value, case_sensitive, match_mode) VALUES (1, 'exact', 'open?', 0, 'any'), (1, 'contains', 'hours', 1, 'all');
      INSERT INTO auto_reply_actions (rule_id, action_type, content, sort_order) VALUES (1, 'reply_text', 'hi', 0), (1, 'reply_text', 'there', 1);
      INSERT INTO auto_reply_schedules (team_id, day_of_week, start_time, end_time, timezone, is_active) VALUES (1, 1, '09:00', '18:00', 'Asia/Taipei', 1), (1, 2, '09:00', '18:00', 'Asia/Taipei', 0);
    `)
    stubs.user = { ...ADMIN }
    stubs.events.length = 0
    stubs.revalidated.length = 0
    stubs.env = {
      sqlite: db, DB: d1Of(db), ENVIRONMENT: 'test', FRONTEND_URL: 'https://x.test', LINE_BOT_ID: '@x',
      CACHE: { get: async () => null, put: async () => undefined, delete: vi.fn(async () => undefined) },
      SESSIONS: { get: async () => null, put: async () => undefined, delete: async () => undefined }
    }
  })
  afterEach(() => db.close())

  it.each([
    { name: 'team edit', op: ['PUT', '/teams/1', { name: 'Renamed', isActive: false }] },
    { name: 'team deletion', op: ['DELETE', '/teams/2'] },
    { name: 'deletion of a team with members and conversations', op: ['DELETE', '/teams/1'] },
    { name: 'tag edit', op: ['PUT', '/tags/1', { name: 'Gold', color: '#FF0000' }] },
    { name: 'tag deletion', op: ['DELETE', '/tags/1'] },
    { name: 'customer nickname', op: ['PATCH', '/customers/7', { customName: 'Nick' }] },
    { name: 'customer tags', op: ['PUT', '/customer-tags/7', { tagIds: [2] }] },
    { name: 'clearing customer tags', op: ['PUT', '/customer-tags/7', { tagIds: [] }] },
    { name: 'settings, including one never stored before', op: ['PUT', '/settings', { general: { timezone: 'UTC' }, advanced: { recallWindowSeconds: 30 }, integrations: { line: { status: 'connected' } } }] },
    { name: 'conversation assignment', op: ['POST', '/conversations/c2/assign', { teamId: 2 }] },
    { name: 'conversation unassignment', op: ['POST', '/conversations/c1/unassign', {}] },
    { name: 'conversation transfer', op: ['POST', '/conversations/c1/transfer', { toTeamId: 2 }] },
    { name: 'conversation close, bringing the wait and unread floor back', op: ['POST', '/conversations/c1/close', {}] },
    { name: 'message edit', op: ['PUT', '/conversations/c1/messages/m0', { content: 'edited' }] },
    { name: 'auto-reply rule edit', op: ['PUT', '/rules/1', { name: 'Hours 2', priority: 5, conditions: [{ conditionType: 'exact', value: 'x' }], actions: [{ actionType: 'reply_text', content: 'bye' }] }] },
    { name: 'auto-reply rule deletion', op: ['DELETE', '/rules/1'] },
    { name: 'business hours', op: ['POST', '/schedules?teamId=1', { schedules: [{ dayOfWeek: 3, startTime: '10:00', endTime: '12:00' }] }] },
    { name: 'first business hours of a team', op: ['POST', '/schedules?teamId=2', { schedules: [{ dayOfWeek: 3, startTime: '10:00', endTime: '12:00' }] }] },
    { name: 'channel edit', op: ['PUT', '/channels/5', { isActive: false, configMetadata: { name: 'Second' }, lineConfig: { channelId: '200' } }] },
    { name: 'channel deactivation', op: ['DELETE', '/channels/5'] },
    { name: 'member status', op: ['PUT', '/members/a1/status', { isActive: false }] },
    { name: 'member role', op: ['PUT', '/members/a1/role', { role: 'admin' }] },
    { name: 'member profile', op: ['PUT', '/members/a1', { displayName: 'Ann', email: 'ann@x' }] },
    { name: 'bulk member update', op: ['POST', '/members/bulk-update', { memberIds: ['a1', 'a2'], updates: { role: 'admin' } }] },
    { name: 'batch member edit', op: ['POST', '/members/batch-edit', { members: [
      { memberId: 'a1', profile: { displayName: 'Ann' }, teamChanges: { add: [3], remove: [1] } }, { memberId: 'a2', profile: { role: 'admin' } }
    ] }] },
    { name: 'member deletion', op: ['DELETE', '/members/a1'] },
    { name: 'bulk member deletion', op: ['POST', '/members/bulk-delete', { memberIds: ['a1', 'a2'] }] },
    { name: 'joining a team', op: ['POST', '/agent-teams/a2/join', { teamId: 2, isPrimary: true }] },
    { name: 'joining several teams', op: ['POST', '/agent-teams/a2/join-multiple', { teamIds: [2, 3] }] },
    { name: 'leaving the primary team', op: ['DELETE', '/agent-teams/a1/leave/1'] },
    { name: 'role in a team', op: ['PUT', '/agent-teams/a1/role/2', { roleInTeam: 'lead' }] },
    { name: 'primary team', op: ['PUT', '/agent-teams/a1/primary/2'] },
    { name: 'adding members to a team', op: ['POST', '/teams/3/members/batch', { agentIds: ['a1', 'a2'] }] },
    { name: 'removing members from a team', op: ['POST', '/teams/1/members/bulk-remove', { agentIds: ['a1', 'a2'] }] }
  ])('$name', async ({ op }) => {
    await roundTrip(() => send(...(op as [string, string, unknown?])))
  })

  // Restoring a creation retires the row instead of erasing it: history keeps pointing at it.
  it.each([
    { name: 'team', op: ['/teams', { name: 'Fresh' }], retired: "SELECT deleted_at IS NOT NULL AS gone FROM teams WHERE name = 'Fresh'" },
    { name: 'tag', op: ['/tags', { name: 'Fresh', color: '#FF0000' }], retired: "SELECT deleted_at IS NOT NULL AS gone FROM tags WHERE name = 'Fresh'" },
    { name: 'rule', op: ['/rules?teamId=1', { name: 'Fresh', triggerType: 'fallback', actions: [{ actionType: 'reply_text', content: 'x' }] }], retired: "SELECT deleted_at IS NOT NULL AND is_active = 0 AS gone FROM auto_reply_rules WHERE name = 'Fresh'" },
    { name: 'member', op: ['/members', { email: 'new@x', password: 'generated', displayName: 'Fresh', role: 'agent' }], retired: "SELECT is_active = 0 AS gone FROM agents WHERE display_name = 'Fresh'" },
    { name: 'channel', op: ['/channels', { platform: 'line', lineConfig: { channelId: '1', channelAccessToken: 't', channelSecret: 's' } }], retired: 'SELECT is_active = 0 AS gone FROM channel_integrations WHERE id <> 5' }
  ])('creating a $name', async ({ op, retired }) => {
    const body = op[1] as Record<string, unknown>
    if ('password' in body) body.password = crypto.randomUUID()
    const res = await send('POST', op[0] as string, body)
    expect(res.status, await res.clone().text()).toBe(201)
    expect(db.prepare(retired).get()).toEqual({ gone: 0 })
    const restored = await restore(lastActivity().id)
    expect(restored.status, await restored.clone().text()).toBe(200)
    expect(db.prepare(retired).get()).toEqual({ gone: 1 })
  })

  it('reopening a conversation can be undone', async () => {
    await send('POST', '/conversations/c1/close', {})
    await send('POST', '/conversations/c1/reopen', {})
    expect((await restore(lastActivity().id)).status).toBe(200)
    expect(db.prepare("SELECT status, awaiting_since FROM conversations WHERE id = 'c1'").get()).toEqual({ status: 'closed', awaiting_since: null })
    expect(stubs.events.map(e => e.method)).toContain('broadcastConversationEvent')
    expect(stubs.events.find(e => e.method === 'broadcastConversationEvent')?.event).toMatchObject({
      type: 'conversation_status_changed', conversationId: 'c1', data: { status: 'closed' }
    })
  })

  it('re-checks the access of members whose role, status or teams were restored', async () => {
    await roundTrip(() => send('POST', '/members/bulk-update', { memberIds: ['a1', 'a2'], updates: { isActive: false } }))
    expect(stubs.revalidated.sort()).toEqual(['user:a1', 'user:a2'])
  })

  it('tells open team pages who joined and left', async () => {
    await send('POST', '/members/batch-edit', { members: [{ memberId: 'a1', teamChanges: { add: [3], remove: [1] } }] })
    stubs.events.length = 0
    expect((await restore(lastActivity().id)).status).toBe(200)
    const teamEvents = stubs.events.filter(e => e.method === 'broadcastTeamMemberEvent').map(e => e.event)
    expect(teamEvents).toHaveLength(2)
    expect(teamEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'team_member_added', teamId: 1, teamName: 'Sales', agentId: 'a1', memberCount: 2 }),
      expect.objectContaining({ type: 'team_member_removed', teamId: 3, teamName: 'Ops', agentId: 'a1', memberCount: 0 })
    ]))
  })

  it('still announces the restore when a cache cannot be cleared', async () => {
    await send('DELETE', '/channels/5')
    stubs.env.CACHE.delete.mockRejectedValue(new Error('kv down'))
    stubs.events.length = 0
    expect((await restore(lastActivity().id)).status).toBe(200)
    expect(stubs.events.map(e => e.method)).toContain('broadcastResourceRestoredEvent')
  })

  it('restoring a channel keeps metadata the log does not hold', async () => {
    const metadata = () => JSON.parse(db.prepare('SELECT config_metadata FROM channel_integrations WHERE id = 5').pluck().get() as string)
    db.prepare("UPDATE channel_integrations SET config_metadata = '{\"name\":\"Main OA\",\"extra\":1}' WHERE id = 5").run()
    await send('PUT', '/channels/5', { configMetadata: { name: 'Second', description: 'Shop' } })
    expect(metadata()).toEqual({ name: 'Second', description: 'Shop', extra: 1 })
    expect((await restore(lastActivity().id)).status).toBe(200)
    expect(metadata()).toEqual({ name: 'Main OA', extra: 1 })
  })

  it('still restores a channel change logged with its whole metadata', async () => {
    await send('PUT', '/channels/5', { configMetadata: { name: 'Second' } })
    const { id, details } = lastActivity()
    const legacy = (state: Record<string, unknown>, configMetadata: string) => {
      const { name: _n, description: _d, ...rest } = state
      return { ...rest, configMetadata }
    }
    db.prepare('UPDATE activities SET details = ? WHERE id = ?').run(JSON.stringify({
      ...details,
      previousState: legacy(details.previousState, '{"name":"Main OA","extra":1}'),
      newState: legacy(details.newState, '{"name":"Second"}')
    }), id)
    expect((await restore(id)).status).toBe(200)
    expect(db.prepare('SELECT config_metadata FROM channel_integrations WHERE id = 5').pluck().get()).toBe('{"name":"Main OA","extra":1}')
  })

  it('says so when another member now uses the email to restore', async () => {
    await send('PUT', '/members/a1', { email: 'new@x' })
    const activity = lastActivity()
    db.prepare("UPDATE agents SET email = 'a1@x' WHERE id = 'a2'").run()
    const res = await restore(activity.id, { force: true })
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'EMAIL_IN_USE' })
  })

  it('deleting a member revokes their sign-ins, so a restore does not revive them', async () => {
    const put = vi.spyOn(stubs.env.CACHE, 'put')
    await send('DELETE', '/members/a1')
    expect(put).toHaveBeenCalledWith('tokens-valid-after:a1', expect.any(String), expect.any(Object))
  })

  it('clears the caches the original operation clears', async () => {
    const cleared = async (op: () => Promise<Response>) => {
      await op()
      stubs.env.CACHE.delete.mockClear()
      await restore(lastActivity().id)
      return stubs.env.CACHE.delete.mock.calls.map((call: unknown[]) => call[0])
    }
    expect(await cleared(() => send('DELETE', '/rules/1'))).toContainEqual(expect.stringContaining('auto-reply:rules'))
    expect(await cleared(() => send('POST', '/schedules?teamId=1', { schedules: [{ dayOfWeek: 3, startTime: '10:00', endTime: '12:00' }] }))).toContain('auto-reply:schedule:global')
    expect(await cleared(() => send('PUT', '/settings', { advanced: { recallWindowSeconds: 30 } }))).toHaveLength(1)
  })

  it('still restores an old settings change that names retired settings', async () => {
    await send('PUT', '/settings', { advanced: { recallWindowSeconds: 30 } })
    const activity = lastActivity()
    db.prepare("INSERT INTO system_settings (key, value, created_at) VALUES ('advanced.sessionExpiry', '7200', ?)").run(T0)
    const details = {
      ...activity.details,
      previousState: { 'general.systemName': 'Old name', 'advanced.sessionExpiry': null },
      newState: { 'general.systemName': 'New name', 'advanced.sessionExpiry': '7200' }
    }
    db.prepare("INSERT INTO system_settings (key, value, created_at) VALUES ('general.systemName', 'New name', ?)").run(T0)
    db.prepare('UPDATE activities SET details = ? WHERE id = ?').run(JSON.stringify(details), activity.id)

    const res = await restore(activity.id)

    expect(res.status, await res.clone().text()).toBe(200)
    expect(db.prepare("SELECT value FROM system_settings WHERE key = 'general.systemName'").pluck().get()).toBe('Old name')
    expect(db.prepare("SELECT count(*) FROM system_settings WHERE key = 'advanced.sessionExpiry'").pluck().get()).toBe(0)
  })

  it('reports what changed since, and restores anyway only when forced', async () => {
    await send('PUT', '/customer-tags/7', { tagIds: [2] })
    const activity = lastActivity()
    db.prepare('DELETE FROM customer_tags').run()

    const conflict = await restore(activity.id)
    expect(conflict.status).toBe(409)
    expect((await conflict.json() as any).data.midChanges).toEqual([
      { field: 'tagIds', valueAtOriginalAction: [2], valueNow: [], valueAfterRestore: [1] }
    ])
    expect((await restore(activity.id, { force: true })).status).toBe(200)
    expect(db.prepare('SELECT tag_id FROM customer_tags').pluck().all()).toEqual([1])
  })

  it('a later change to updated_at alone is not a conflict', async () => {
    await send('PATCH', '/customers/7', { customName: 'Nick' })
    db.prepare("UPDATE customers SET updated_at = '2030-01-01T00:00:00.000Z'").run()
    expect((await restore(lastActivity().id)).status).toBe(200)
  })

  it('an unrelated later change to the same member is neither a conflict nor overwritten', async () => {
    await send('PUT', '/members/a1/role', { role: 'admin' })
    db.prepare("UPDATE agents SET display_name = 'Later' WHERE id = 'a1'").run()
    expect((await restore(lastActivity().id)).status).toBe(200)
    expect(db.prepare("SELECT role, display_name FROM agents WHERE id = 'a1'").get()).toEqual({ role: 'agent', display_name: 'Later' })
  })

  it('refuses to change the role or status of the person restoring', async () => {
    await send('PUT', '/members/a1/role', { role: 'admin' })
    const activity = lastActivity()
    stubs.user = { ...ADMIN, id: 'a1', userId: 'a1' }
    const res = await restore(activity.id)
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ code: 'CANNOT_RESTORE_SELF' })
    expect(db.prepare("SELECT role FROM agents WHERE id = 'a1'").get()).toEqual({ role: 'admin' })
  })

  describe('deleting a team', () => {
    const conversation = (id: string) => db.prepare('SELECT assigned_team_id, status FROM conversations WHERE id = ?').get(id)
    const teamsOf = (id: string) => db.prepare('SELECT team_id, is_primary FROM agent_teams WHERE agent_id = ? ORDER BY team_id').all(id)

    it('removes its members and returns its conversations to the shared pool', async () => {
      db.exec("INSERT INTO conversations (id, customer_id, status, assigned_team_id) VALUES ('c3', 7, 'closed', 1)")
      expect((await send('DELETE', '/teams/1')).status).toBe(200)
      expect(conversation('c1')).toEqual({ assigned_team_id: null, status: 'active' })
      expect(conversation('c3')).toEqual({ assigned_team_id: null, status: 'closed' })
      // a1 keeps team 2, which becomes the primary one
      expect(teamsOf('a1')).toEqual([{ team_id: 2, is_primary: 1 }])
      expect(teamsOf('a2')).toEqual([])
      expect(stubs.revalidated.sort()).toEqual(['user:a1', 'user:a2'])
      const announced = stubs.events.filter(e => e.method === 'broadcastConversationEvent').map(e => e.event)
      expect(announced).toEqual([expect.objectContaining({ type: 'conversation_unassigned', conversationId: 'c1' })])

      expect((await restore(lastActivity().id)).status).toBe(200)
      expect(conversation('c1')).toEqual({ assigned_team_id: 1, status: 'assigned' })
      expect(conversation('c3')).toEqual({ assigned_team_id: 1, status: 'closed' })
      expect(teamsOf('a1')).toEqual([{ team_id: 1, is_primary: 1 }, { team_id: 2, is_primary: 0 }])
      expect(stubs.events.map(e => e.event.type)).toContain('conversation_assigned')
    })

    it('a restore leaves alone what was reassigned, and members deleted, since', async () => {
      await send('DELETE', '/teams/1')
      const activity = lastActivity()
      await send('POST', '/conversations/c1/assign', { teamId: 2 })
      await send('DELETE', '/members/a2')
      expect((await restore(activity.id)).status).toBe(200)
      expect(conversation('c1')).toEqual({ assigned_team_id: 2, status: 'assigned' })
      expect(teamsOf('a2')).toEqual([])
      expect(teamsOf('a1')).toHaveLength(2)
    })

    it('cannot be done twice, and nothing can be assigned to it afterwards', async () => {
      await send('DELETE', '/teams/1')
      expect((await send('DELETE', '/teams/1')).status).toBe(404)
      expect((await send('POST', '/conversations/c2/assign', { teamId: 1 })).status).toBe(404)
      expect((await send('POST', '/conversations/c2/transfer', { toTeamId: 1 })).status).toBe(404)
      expect((await send('POST', '/conversations/bulk', { operation: 'assign', conversationIds: ['c2'], data: { teamId: 1 } })).status).toBe(404)
      expect(conversation('c2')).toEqual({ assigned_team_id: null, status: 'active' })
    })

    it('an older restore cannot assign a conversation, or add a member, to it', async () => {
      await send('POST', '/conversations/c1/unassign', {})
      const unassigned = lastActivity()
      await send('DELETE', '/agent-teams/a2/leave/1')
      const left = lastActivity()
      await send('DELETE', '/teams/1')

      const res = await restore(unassigned.id, { force: true })
      expect(res.status).toBe(422)
      expect(await res.json()).toMatchObject({ code: 'TEAM_DELETED' })
      await restore(left.id, { force: true })
      expect(teamsOf('a2')).toEqual([])
    })

    it('undoing the creation of a team in use asks to delete it instead', async () => {
      await send('POST', '/teams', { name: 'Fresh' })
      const created = lastActivity()
      const teamId = Number(created.resource_id)
      await send('POST', `/teams/${teamId}/members/batch`, { agentIds: ['a1'] })
      const res = await restore(created.id, { force: true })
      expect(res.status).toBe(422)
      expect(await res.json()).toMatchObject({ code: 'TEAM_IN_USE' })
    })
  })

  it('an operation stays restorable for 7 days', async () => {
    await send('DELETE', '/rules/1')
    const activity = lastActivity()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const done = Date.parse(activity.created_at)
      vi.setSystemTime(done + 7 * 86_400_000 + 60_000)
      expect((await restore(activity.id)).status).toBe(410)
      vi.setSystemTime(done + 7 * 86_400_000 - 60_000)
      expect((await restore(activity.id)).status).toBe(200)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a deleted member is hidden, signed out and restorable for 30 days', async () => {
    expect((await send('DELETE', '/members/a1')).status).toBe(200)
    const activity = lastActivity()
    expect(db.prepare("SELECT is_active, deleted_at IS NOT NULL AS deleted FROM agents WHERE id = 'a1'").get()).toEqual({ is_active: 0, deleted: 1 })
    expect(db.prepare("SELECT count(*) FROM agent_teams WHERE agent_id = 'a1'").pluck().get()).toBe(0)
    expect(stubs.revalidated).toContain('user:a1')

    const days = (Date.parse(activity.details.restorePolicy.expiresAt) - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(29.9)
    expect(days).toBeLessThanOrEqual(30)
  })

  it('an older change to a member cannot be restored while the member is deleted', async () => {
    await send('PUT', '/members/a1/status', { isActive: false })
    const activity = lastActivity()
    await send('DELETE', '/members/a1')
    const res = await restore(activity.id, { force: true })
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'RESOURCE_NOT_FOUND' })
    expect(db.prepare("SELECT is_active FROM agents WHERE id = 'a1'").pluck().get()).toBe(0)
  })

  it('member edits do not reach a deleted member', async () => {
    await send('DELETE', '/members/a1')
    for (const [path, body] of [['status', { isActive: true }], ['role', { role: 'admin' }]] as const) {
      expect((await send('PUT', `/members/a1/${path}`, body)).status).toBeGreaterThanOrEqual(400)
    }
    expect(db.prepare("SELECT is_active, role FROM agents WHERE id = 'a1'").get()).toEqual({ is_active: 0, role: 'agent' })
  })

  it('adding a deleted email again does not revive the old sign-ins', async () => {
    await send('DELETE', '/members/a1')
    const put = vi.spyOn(stubs.env.CACHE, 'put')
    expect((await send('POST', '/members', { email: 'a1@x', password: crypto.randomUUID(), displayName: 'Again', role: 'agent' })).status).toBe(201)
    expect(put).toHaveBeenCalledWith('tokens-valid-after:a1', expect.any(String), expect.any(Object))
  })

  it('a member purged since cannot be restored into', async () => {
    await send('PUT', '/members/a1/role', { role: 'admin' })
    db.prepare("DELETE FROM agents WHERE id = 'a1'").run()
    const res = await restore(lastActivity().id, { force: true })
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'RESOURCE_NOT_FOUND' })
  })

  it('a save that changes nothing logs nothing', async () => {
    await send('PUT', '/settings', { general: { timezone: 'Asia/Tokyo' } })
    await send('PUT', '/customer-tags/7', { tagIds: [1] })
    await send('PUT', '/rules/1', { name: 'Hours' })
    await send('PUT', '/channels/5', { isActive: true })
    expect(db.prepare('SELECT count(*) FROM activities').pluck().get()).toBe(0)
  })

  it.each([
    ['a password reset', () => send('POST', '/members/a1/reset', { newPassword: crypto.randomUUID() })],
    ['new channel credentials', () => send('PUT', '/channels/5', { lineConfig: { channelSecret: crypto.randomUUID() } })]
  ])('%s says why it cannot be restored', async (_name, op) => {
    expect((await op()).status).toBe(200)
    expect(lastActivity().details).toMatchObject({ reversible: false, irreversibleReason: expect.stringMatching(/[\u4e00-\u9fff]/) })
    expect((await restore(lastActivity().id)).status).toBe(422)
  })

  it('a deleted team leaves the team list, and comes back when restored', async () => {
    const names = async () => ((await (await send('GET', '/teams')).json()) as any).data.map((t: any) => t.name)
    await send('DELETE', '/teams/2')
    const activity = lastActivity()
    expect(await names()).not.toContain('Support')
    await restore(activity.id)
    expect(await names()).toContain('Support')
  })
})
