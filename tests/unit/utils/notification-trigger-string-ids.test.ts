// Agent ids are strings such as agent-<ms>-<rand>; they must reach the notifications table as they are
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import * as schema from '@/db/schema'
import { createTables } from '@tests/helpers/drizzle-tables'
import { d1Of } from '@tests/helpers/sqlite-d1'

const push = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/services/websocket-broadcast-service', () => ({
  WebSocketBroadcastService: class { broadcastNotificationEvent = push }
}))

import {
  triggerAgentRemovedFromTeamNotification,
  triggerSystemNotification,
  triggerTaskReminderNotification
} from '@/utils/notification-trigger'
import type { Bindings } from '@/types'

const agentId = 'agent-1766000000000-ab12cd'
let db: Database.Database
const env = () => ({ DB: d1Of(db) }) as unknown as Bindings

beforeEach(() => {
  vi.clearAllMocks()
  db = new Database(':memory:')
  createTables(db, [schema.notifications])
})

describe('notification triggers with string agent ids', () => {
  it.each([
    ['removed from team', () => triggerAgentRemovedFromTeamNotification(env(), { agentId, teamId: 1, teamName: 'One', removedBy: 'Admin' })],
    ['task reminder', () => triggerTaskReminderNotification(env(), { userId: agentId, reminderId: 'r1', title: 'Call', content: '' })],
    ['system message', () => triggerSystemNotification(env(), { userIds: [agentId], title: 'Hi', content: 'There' })]
  ])('%s is stored and pushed', async (_name, trigger) => {
    await trigger()

    expect(db.prepare('SELECT user_id FROM notifications').all()).toEqual([{ user_id: agentId }])
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ userId: agentId }))
  })
})
