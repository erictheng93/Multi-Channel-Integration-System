import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

// Every DB terminal (get/all/await) pops the next queued result.
const queue: unknown[] = []
const next = () => (queue.length ? queue.shift() : undefined)
const chain: any = new Proxy(function () {}, {
  get: (_t, prop) => {
    if (prop === 'get' || prop === 'all') return () => Promise.resolve(next())
    if (prop === 'then') return (res: (v: unknown) => void) => res(next())
    return () => chain
  },
  apply: () => chain
})
vi.mock('@/db/drizzle-factory', () => ({ createDbClient: () => chain }))

const mockAccess = vi.fn()
vi.mock('@/services/conversation-access', () => ({
  canConversationBeAccessedBy: (...a: unknown[]) => mockAccess(...a)
}))

let currentUser: any
vi.mock('@/middleware/auth', () => ({
  jwtAuth: async (c: any, n: any) => {
    c.set('user', currentUser)
    c.set('jwtPayload', { userId: currentUser.id, role: 'agent', allowedTeamIds: [1, 2] }) // stale JWT claims
    await n()
  }
}))
vi.mock('@/utils/logger', () => ({
  createContextLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))
vi.mock('@modules/activities', () => ({
  ActivityService: class { logActivity = () => Promise.resolve() },
  ACTIVITY_ACTIONS: {}, RESOURCE_TYPES: {}
}))
vi.mock('@/utils/file-url', () => ({
  getSignedFileUrl: async () => 'u', PERSISTENT_ATTACHMENT_URL_TTL_SECONDS: 1
}))
vi.mock('@/services/websocket-broadcast-service', () => ({ WebSocketBroadcastService: class {} }))

import conversationTagsHandler from '@/modules/conversations/handlers/conversation-tags'

const app = new Hono()
app.route('/c', conversationTagsHandler)
const call = (path: string, init?: RequestInit) => app.request(path, init, {})
const json = (method: string, body: unknown) => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
})
const denied = { allowed: false, conversation: { id: 'x' } }

beforeEach(() => {
  queue.length = 0
  mockAccess.mockReset()
  currentUser = { id: 'a1', role: 'agent', allowedTeamIds: [1] }
})

describe('F04 messaging routes apply conversation visibility', () => {
  it('conversation tags GET/POST/DELETE return 403 for a foreign conversation', async () => {
    mockAccess.mockResolvedValue(denied)
    expect((await call('/c/conv_b/tags')).status).toBe(403)
    expect((await call('/c/conv_b/tags', json('POST', { tagIds: [1] }))).status).toBe(403)
    expect((await call('/c/conv_b/tags', json('DELETE', { tagIds: [1] }))).status).toBe(403)
  })
})

describe('F18 message-service attachment linking', () => {
  async function run(eligibleRows: Array<{ id: string }>) {
    const { MessageService } = await import('@modules/conversations/services/message-service')
    const inserted: any[] = []
    const updates: any[] = []
    const selects: unknown[][] = [
      [{ conversation: { id: 'conv_a' }, customer: { platform: 'facebook', platformUserId: 'u' } }],
      eligibleRows
    ]
    const sel = (): any => {
      const rows = selects.shift() ?? []
      const c: any = { from: () => c, leftJoin: () => c, where: () => c, limit: () => c, orderBy: () => c,
        then: (r: any, j?: any) => Promise.resolve(rows).then(r, j), get: async () => rows[0] }
      return c
    }
    const db: any = {
      select: sel,
      insert: () => ({ values: async (v: unknown) => { inserted.push(v) } }),
      update: () => ({ set: (v: unknown) => ({ where: async () => { updates.push(v) } }) })
    }
    const svc = new MessageService({ DB: {}, KV_CACHE: undefined } as any)
    ;(svc as any).db = db
    await svc.createPendingMessage({ conversationId: 'conv_a', content: 'x', senderId: 'a1', attachmentIds: ['foreign'] } as any).catch(() => {})
    return { inserted, updates: updates.filter(u => 'messageId' in u) }
  }

  it('does not link attachments the sender does not own for this conversation', async () => {
    const { inserted, updates } = await run([])
    expect(updates).toHaveLength(0)
    expect(JSON.parse(inserted[0].metadata).attachmentIds).toBeUndefined()
  })

  it('links the sender own upload from the same conversation', async () => {
    const { updates } = await run([{ id: 'foreign' }])
    expect(updates[0]).toMatchObject({ conversationId: 'conv_a' })
  })
})
