// Admin operations must leave an activity row, with the old values, and never a secret.
// Real handlers and SQL; only auth, the channel service, Durable Objects and KV are stubbed.

import Database from 'better-sqlite3'
import { Hono, type Context, type Next } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '@/db/schema'
import { createTables } from '../../helpers/drizzle-tables'
import { d1Of } from '../../helpers/sqlite-d1'

const ADMIN = { id: 'admin-1', userId: 'admin-1', role: 'admin', displayName: 'Boss', username: 'boss', primaryTeamId: 1 }

const signIn = (c: Context, next: Next) => {
  c.set('user' as never, ADMIN as never)
  c.set('jwtPayload' as never, ADMIN as never)
  return next()
}
const pass = () => (_c: Context, next: Next) => next()

const channel = vi.hoisted(() => ({ row: {} as Record<string, unknown>, updateFails: false }))

vi.mock('@/middleware/auth', async (original) => ({
  ...(await original<object>()),
  jwtAuth: (c: Context, next: Next) => signIn(c, next),
  requireAdmin: () => pass(),
  requireRole: () => pass(),
  requireManagerOrAdmin: () => pass()
}))
vi.mock('@/utils/auth-jwt', async (original) => ({ ...(await original<object>()), bumpTokensValidAfter: async () => undefined }))
vi.mock('@/services/websocket-access-revocation', () => ({ revokeUserWebSocketSessions: async () => undefined }))
vi.mock('@/services/websocket-broadcast-service', () => ({
  WebSocketBroadcastService: class { broadcastCustomerTagEvent = async () => undefined }
}))
vi.mock('@modules/file-management/middleware/file-auth', async (original) => ({
  ...(await original<object>()), canDeleteFile: async () => 'ok'
}))
vi.mock('@modules/integrations/services/channel-service', () => ({
  ChannelService: class {
    getChannel = async () => ({ ...channel.row })
    updateChannel = async (req: Record<string, any>) => {
      if (channel.updateFails) return { success: false, error: 'nope' }
      const config = { ...JSON.parse(channel.row.config as string) }
      if (req.lineConfig?.channelId) config.channelId = req.lineConfig.channelId
      channel.row = {
        ...channel.row,
        config: JSON.stringify(config),
        isActive: req.isActive ?? channel.row.isActive,
        configMetadata: req.configMetadata ? JSON.stringify(req.configMetadata) : channel.row.configMetadata
      }
      return { success: true, data: { ...channel.row } }
    }
    deactivateChannel = async () => true
  }
}))

const { default: passwordHandler } = await import('@/modules/teams/handlers/password')
const { default: channelHandler } = await import('@/modules/integrations/handlers/channel-handler')
const { default: rules } = await import('@/modules/auto-reply/handlers/auto-reply-rules')
const { default: schedules } = await import('@/modules/auto-reply/handlers/auto-reply-schedules')
const { updateSettings } = await import('@/modules/system/handlers/system-settings')
const { customerTagsHandler } = await import('@/modules/customer/handlers/customer-tags')
const { requireIntId } = await import('@/middleware/param-validator')
const { default: files } = await import('@/modules/file-management/handlers/file-main')
const { default: backup } = await import('@/modules/data/handlers/backup')

describe('activity log coverage', () => {
  let db: Database.Database
  let env: Record<string, unknown>
  const app = new Hono()
  app.use('*', signIn)
  app.route('/members', passwordHandler)
  app.route('/channels', channelHandler)
  app.route('/rules', rules)
  app.route('/schedules', schedules)
  app.route('/files', files)
  app.route('/backup', backup)
  app.put('/settings', updateSettings as never)
  app.put('/customers/:customerId/tags', requireIntId('customerId') as never, customerTagsHandler.setCustomerTags as never)

  const send = (method: string, path: string, body?: unknown) => app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9', 'User-Agent': 'vitest' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  }, env)

  const logged = () => (db.prepare('SELECT * FROM activities ORDER BY id').all() as Array<Record<string, any>>)
    .map(row => ({ ...row, details: JSON.parse(row.details) } as Record<string, any>))

  beforeEach(() => {
    db = new Database(':memory:')
    createTables(db, [
      schema.activities, schema.agents, schema.customers, schema.tags, schema.customerTags, schema.systemSettings,
      schema.autoReplyRules, schema.autoReplyConditions, schema.autoReplyActions, schema.autoReplySchedules,
      schema.fileAttachments
    ])
    db.exec(`
      INSERT INTO agents (id, email, password_hash, display_name, role, is_active) VALUES ('a1', 'a1@x', 'OLD', 'Amy', 'agent', 1);
      INSERT INTO customers (id, display_name) VALUES (7, 'Carol');
      INSERT INTO tags (id, name, is_active) VALUES (1, 'VIP', 1), (2, 'New', 1);
      INSERT INTO customer_tags (customer_id, tag_id) VALUES (7, 1);
      INSERT INTO system_settings (key, value) VALUES ('general.timezone', 'Asia/Tokyo');
      INSERT INTO file_attachments (id, filename, r2_key) VALUES ('f1', 'quote.pdf', 'k/quote.pdf');
    `)
    channel.updateFails = false
    channel.row = {
      id: 5, teamId: 1, platform: 'line', isActive: true, config: JSON.stringify({ channelId: '100' }),
      credentials: 'ENCRYPTED', configMetadata: JSON.stringify({ name: 'Main OA' })
    }
    env = {
      DB: d1Of(db),
      CACHE: { get: async () => null, put: async () => undefined, delete: async () => undefined },
      R2_BUCKET: { delete: async () => undefined },
      R2_BACKUP: {
        get: async (key: string) => key === 'daily/db.sql.gz' ? { size: 42, body: 'dump' } : null,
        createMultipartUpload: async () => ({
          uploadPart: async (partNumber: number) => ({ partNumber, etag: 'e' }),
          complete: async () => undefined, abort: async () => undefined
        })
      }
    }
  })
  afterEach(() => db.close())

  it('password reset names the member and who did it, without the password', async () => {
    const newPassword = crypto.randomUUID()
    expect((await send('POST', '/members/a1/reset', { newPassword, policy: 'must_change' })).status).toBe(200)

    const [row, ...rest] = logged()
    expect(rest).toEqual([])
    expect(row).toMatchObject({
      user_id: 'admin-1', user_name: 'Boss', user_role: 'admin', action: 'user_update', resource_type: 'user',
      resource_id: 'a1', ip_address: '203.0.113.9', user_agent: 'vitest',
      details: { event: 'password_reset', targetName: 'Amy', passwordPolicy: 'must_change' }
    })
    const { hash } = db.prepare("SELECT password_hash AS hash FROM agents WHERE id = 'a1'").get() as { hash: string }
    expect(JSON.stringify(row)).not.toContain(newPassword)
    expect(JSON.stringify(row)).not.toContain(hash)
  })

  it('a reset that matches no member logs nothing', async () => {
    expect((await send('POST', '/members/ghost/reset', { newPassword: crypto.randomUUID() })).status).toBe(404)
    expect(logged()).toEqual([])
  })

  it('channel update records old and new values and only the fact that credentials changed', async () => {
    const secret = crypto.randomUUID()
    const res = await send('PUT', '/channels/5', {
      lineConfig: { channelId: '200', channelSecret: secret }, isActive: false, configMetadata: { name: 'Second OA' }
    })
    expect(res.status).toBe(200)

    const [row] = logged()
    expect(row).toMatchObject({ action: 'integration_update', resource_type: 'integration', resource_id: '5' })
    expect(row.details).toMatchObject({ channelName: 'Second OA', platform: 'line', teamId: 1 })
    expect(row.details.changes).toHaveLength(4)
    expect(row.details.changes).toEqual(expect.arrayContaining([
      { field: 'isActive', old: 'true', new: 'false' },
      { field: 'name', old: 'Main OA', new: 'Second OA' },
      { field: 'channelId', old: '100', new: '200' },
      { field: 'credentials', new: '已更新' }
    ]))
    expect(JSON.stringify(row)).not.toMatch(new RegExp(`${secret}|ENCRYPTED`))
  })

  it('channel metadata other than name and description never reaches the log', async () => {
    const [stored, sent] = [crypto.randomUUID(), crypto.randomUUID()]
    channel.row.configMetadata = JSON.stringify({ name: 'Main OA', token: stored })
    expect((await send('PUT', '/channels/5', { configMetadata: { description: 'Shop', token: sent } })).status).toBe(200)
    expect((await send('DELETE', '/channels/5')).status).toBe(200)

    expect(logged()).toHaveLength(2)
    expect(logged()[0].details.changes).toEqual([{ field: 'description', new: 'Shop' }])
    expect(JSON.stringify(logged())).not.toMatch(new RegExp(`${stored}|${sent}`))
  })

  it('a failed channel update logs nothing; deactivating logs the channel', async () => {
    channel.updateFails = true
    expect((await send('PUT', '/channels/5', { isActive: false })).status).toBe(400)
    expect(logged()).toEqual([])

    expect((await send('DELETE', '/channels/5')).status).toBe(200)
    expect(logged()).toMatchObject([{
      action: 'integration_delete', resource_type: 'integration', resource_id: '5',
      details: { channelName: 'Main OA', platform: 'line', teamId: 1 }
    }])
  })

  it('auto-reply rules log create, the changed fields of an update, and delete', async () => {
    const action = { actionType: 'reply_text', content: 'hi' }
    const created = await send('POST', '/rules?teamId=1', {
      name: 'Hours', triggerType: 'keyword', conditions: [{ conditionType: 'exact', value: 'open?' }], actions: [action]
    })
    expect(created.status).toBe(201)
    const { data: { id } } = await created.json() as { data: { id: number } }

    // The editor sends the whole rule back; only what differs belongs in the log
    expect((await send('PUT', `/rules/${id}`, {
      name: 'Hours', triggerType: 'keyword', priority: 5,
      conditions: [{ conditionType: 'exact', value: 'open?' }], actions: [{ ...action, content: 'hello' }]
    })).status).toBe(200)
    expect((await send('DELETE', `/rules/${id}`)).status).toBe(200)

    const rows = logged()
    expect(rows.map(r => r.action)).toEqual(['auto_reply_rule_create', 'auto_reply_rule_update', 'auto_reply_rule_delete'])
    for (const row of rows) {
      expect(row).toMatchObject({ user_id: 'admin-1', resource_type: 'auto_reply', resource_id: String(id), details: { ruleName: 'Hours', teamId: 1 } })
    }
    const changes = rows[1].details.changes as Array<{ field: string; old: string; new: string }>
    expect(changes.map(change => change.field)).toEqual(['priority', 'actions'])
    expect(changes[0]).toEqual({ field: 'priority', old: '100', new: '5' })
    expect(changes[1].old).toContain('"hi"')
    expect(changes[1].new).toContain('"hello"')
  })

  it('business hours log the days that changed', async () => {
    const save = (days: Array<[number, string]>) => send('POST', '/schedules?teamId=1', {
      schedules: days.map(([dayOfWeek, startTime]) => ({ dayOfWeek, startTime, endTime: '18:00' }))
    })
    expect((await save([[1, '09:00'], [2, '09:00']])).status).toBe(200)
    expect((await save([[1, '09:00'], [2, '10:00']])).status).toBe(200)

    expect(logged()[1]).toMatchObject({ action: 'auto_reply_schedule_update', resource_type: 'auto_reply', resource_id: '1' })
    expect(logged()[1].details).toMatchObject({
      teamId: 1, changes: [{ field: 'day2', old: '09:00-18:00 Asia/Taipei', new: '10:00-18:00 Asia/Taipei' }]
    })
  })

  it('settings record the previous value of what actually changed', async () => {
    const res = await send('PUT', '/settings', {
      general: { timezone: 'UTC' }, advanced: { recallWindowSeconds: 30 }
    })
    expect(res.status).toBe(200)
    expect(logged()[0].details.changes).toEqual([
      { field: 'general.timezone', old: 'Asia/Tokyo', new: 'UTC' },
      { field: 'advanced.recallWindowSeconds', new: '30' }
    ])
  })

  it('settings saved at the same time each log the value they replaced', async () => {
    await Promise.all(['UTC', 'Asia/Taipei'].map(timezone => send('PUT', '/settings', { general: { timezone } })))
    const [first, second] = logged().map(row => row.details.changes[0])
    expect(first.old).toBe('Asia/Tokyo')
    expect(second.old).toBe(first.new)
  })

  it('customer tags record the tags that were replaced', async () => {
    expect((await send('PUT', '/customers/7/tags', { tagIds: [2] })).status).toBe(200)
    expect(logged()[0]).toMatchObject({
      action: 'tag_assign', resource_id: '7',
      details: { customerName: 'Carol', previousTagIds: [1], tagIds: [2], changes: [{ field: 'tags', old: 'VIP', new: 'New' }] }
    })
  })

  it('file deletion logs the file name', async () => {
    expect((await send('DELETE', '/files/f1')).status).toBe(200)
    expect(logged()).toMatchObject([{ action: 'file_delete', resource_type: 'file', resource_id: 'f1', details: { filename: 'quote.pdf' } }])
  })

  it('a manual backup logs its key', async () => {
    const res = await send('POST', '/backup/run')
    expect(res.status).toBe(200)
    const { data } = await res.json() as { data: { key: string; size: number } }
    expect(logged()).toMatchObject([{ action: 'system_backup', resource_type: 'system', details: { key: data.key, size: data.size } }])
  })

  it('a backup download logs which file and who took it', async () => {
    const res = await send('GET', '/backup/download?key=daily/db.sql.gz')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('dump')
    expect(logged()).toMatchObject([{
      user_id: 'admin-1', action: 'system_backup_download', resource_type: 'system', ip_address: '203.0.113.9',
      details: { key: 'daily/db.sql.gz', size: 42 }
    }])
  })

  it('a download that finds no backup logs nothing', async () => {
    expect((await send('GET', '/backup/download?key=daily/gone.sql.gz')).status).toBe(404)
    expect((await send('GET', '/backup/download?key=secrets/x.sql')).status).toBe(400)
    expect(logged()).toEqual([])
  })
})
