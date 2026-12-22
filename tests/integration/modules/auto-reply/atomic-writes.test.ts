import Database from 'better-sqlite3'
import type { Context, Next } from 'hono'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import schedules from '@/modules/auto-reply/handlers/auto-reply-schedules'
import rules from '@/modules/auto-reply/handlers/auto-reply-rules'
import { getBusinessHoursStatus } from '@/modules/auto-reply/services/schedule-service'
import type { Bindings } from '@/types'
import { d1Of, readMigration } from '../../../helpers/sqlite-d1'

vi.mock('@/middleware/auth', () => ({
  jwtAuth: (c: Context, next: Next) => { c.set('user' as never, { id: 'admin-1', role: 'admin' } as never); return next() },
  requireAdmin: () => (_c: Context, next: Next) => next(),
}))

let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  db.exec('CREATE TABLE teams (id INTEGER PRIMARY KEY); INSERT INTO teams VALUES (1); CREATE TABLE agents (id TEXT PRIMARY KEY)')
  db.exec(readMigration('0043_add_auto_reply_tables.sql'))
  db.exec(readMigration('0049_add_allow_push_fallback.sql'))
})
afterEach(() => db.close())

it('preserves the saved schedule and its caches when a replacement fails', async () => {
  const env = { DB: d1Of(db), CACHE: { delete: vi.fn() } }
  const save = (days: number[]) => schedules.request('/?teamId=1', {
    method: 'POST',
    body: JSON.stringify({
      schedules: days.map(dayOfWeek => ({ dayOfWeek, startTime: '09:00', endTime: '17:00' })),
    }),
  }, env)

  const saved = await save([1])
  expect(saved.status).toBe(200)
  expect(await saved.json()).toMatchObject({ data: [{ teamId: 1, dayOfWeek: 1, isActive: true }] })
  expect(env.CACHE.delete).toHaveBeenCalledWith('auto-reply:schedule:global')
  env.CACHE.delete.mockClear()

  expect((await save([2, 2])).status).toBeGreaterThanOrEqual(400)
  expect(db.prepare('SELECT day_of_week FROM auto_reply_schedules').pluck().all()).toEqual([1])
  expect(env.CACHE.delete).not.toHaveBeenCalled()
})

it('distinguishes all days disabled from a team with no configured schedule on a cache miss', async () => {
  const env = { DB: d1Of(db), CACHE: { get: vi.fn(), put: vi.fn() } } as unknown as Bindings
  db.exec(`INSERT INTO auto_reply_schedules (team_id, day_of_week, start_time, end_time, is_active)
    VALUES (1, 1, '09:00', '17:00', 0)`)
  expect(await getBusinessHoursStatus(1, env)).toMatchObject({ hasSchedule: true, isOpen: false })
  expect(await getBusinessHoursStatus(2, env)).toMatchObject({ hasSchedule: false, isOpen: true })
})

it('saves each rule with its own children and rolls back failed creates and updates', async () => {
  const env = { DB: d1Of(db), CACHE: { delete: vi.fn() } }
  const save = (name: string, content: string | null, ruleId?: number) =>
    rules.request(ruleId ? `/${ruleId}` : '/?teamId=1', {
      method: ruleId ? 'PUT' : 'POST',
      body: JSON.stringify({
        name, triggerType: 'keyword',
        conditions: [{ conditionType: 'exact', value: name }],
        actions: [{ actionType: 'reply_text', content }],
      }),
    }, env)

  const [first, second] = await Promise.all([save('one', 'a'), save('two', 'b')])
  expect([first.status, second.status]).toEqual([201, 201])
  const { data } = await first.json() as { data: { id: number } }
  expect((await save('broken create', null)).status).toBeGreaterThanOrEqual(400)
  expect((await save('broken update', null, data.id)).status).toBeGreaterThanOrEqual(400)
  expect(db.prepare('SELECT name FROM auto_reply_rules ORDER BY name').pluck().all()).toEqual(['one', 'two'])
  expect(db.prepare(`
    SELECT r.name, c.value, a.content FROM auto_reply_rules r
    JOIN auto_reply_conditions c ON c.rule_id = r.id
    JOIN auto_reply_actions a ON a.rule_id = r.id ORDER BY r.name
  `).raw().all()).toEqual([['one', 'one', 'a'], ['two', 'two', 'b']])
})
