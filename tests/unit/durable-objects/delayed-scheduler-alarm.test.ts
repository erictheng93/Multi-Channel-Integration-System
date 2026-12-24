import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const deliver = vi.fn()
const markFailed = vi.fn(async () => true)
vi.mock('../../../src/modules/conversations/services/message-delivery-service', () => ({
  MessageDeliveryService: class { deliver = deliver; markFailed = markFailed },
}))

import { DelayedMessageScheduler } from '@/durable-objects/DelayedMessageScheduler'
import { cancelBufferedDelivery } from '@/modules/conversations/services/buffered-send-scheduler'
import { handleCatastrophicError } from '@/durable-objects/delayed-message/retry-handler'
import { restoreState } from '@/durable-objects/delayed-message/schedule-manager'

function harness(extra: Array<[string, unknown]> = [], failDlq = false, withMessage = true) {
  let alarm: number | null = null
  let ready = Promise.resolve()
  const pending: Array<[string, unknown]> = withMessage ? [['msg:m1', {
    id: 'm1', conversationId: 'c1', mode: 'deliver-by-ref', status: 'pending',
    scheduledAt: Date.now() - 1, createdAt: Date.now(),
  }]] : []
  const values = new Map<string, unknown>([...pending, ...extra])
  const state = {
    id: { toString: () => 'do-1' },
    blockConcurrencyWhile(fn: () => Promise<void>) { ready = fn() },
    storage: {
      async get(key: string) { return structuredClone(values.get(key)) },
      async put(key: string, value: unknown) {
        if (failDlq && key.startsWith('dlq:')) throw new Error('DLQ storage unavailable')
        values.set(key, structuredClone(value))
      },
      async delete(key: string | string[]) { for (const k of [key].flat()) values.delete(k) },
      async list({ prefix }: { prefix: string }) {
        return structuredClone(new Map([...values].filter(([k]) => k.startsWith(prefix))))
      },
      async getAlarm() { return alarm },
      async setAlarm(value: number) { alarm = value },
      async deleteAlarm() { alarm = null },
    },
  }
  const scheduler = new DelayedMessageScheduler(state as any, {} as any)
  return {
    ready: () => ready, alarm: () => alarm, values, scheduler, storage: state.storage as any,
    async restart() {
      new DelayedMessageScheduler(state as any, {} as any)
      await ready
    },
    async fire() {
      if (alarm !== null) vi.setSystemTime(Math.max(Date.now(), alarm))
      alarm = null
      await scheduler.alarm()
    },
  }
}

describe('DelayedMessageScheduler alarm chain', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('idle: an empty scheduler arms nothing on cold start or on a stray alarm', async () => {
    deliver.mockClear()
    const h = harness([], false, false)
    await h.ready()
    expect(h.alarm()).toBeNull()
    await h.fire()
    expect(h.alarm()).toBeNull()
    expect(deliver).not.toHaveBeenCalled()
  })

  it('re-arms a failed deliver-by-ref with backoff and stops after bounded retries', async () => {
    deliver.mockRejectedValue(new Error('infra down'))
    const h = harness()
    await h.ready()
    await h.fire()
    // Not stalled (alarm re-armed) and not hot-looping (alarm is in the future).
    expect(h.alarm()).toBeGreaterThan(Date.now() + 1000)
    let runs = 1
    while (h.alarm() !== null && runs < 10) { await h.fire(); runs++ }
    expect(h.alarm()).toBeNull()
    expect(runs).toBe(4)
    expect(h.values.has('msg:m1')).toBe(false)
    expect(h.values.has('dlq:m1')).toBe(true)
    expect(deliver).toHaveBeenCalledWith('m1', { throwIfUnsent: true })
    expect(markFailed).toHaveBeenCalledTimes(1)
  })

  it('keeps trying, with a hard stop, while the row cannot be marked failed', async () => {
    deliver.mockRejectedValue(new Error('infra down'))
    markFailed.mockClear().mockResolvedValue(false)
    const h = harness()
    await h.ready()
    let runs = 0
    do { await h.fire(); runs++ } while (h.alarm() !== null && runs < 20)
    expect(runs).toBe(10)
    expect(h.alarm()).toBeNull()
    expect(h.values.has('msg:m1')).toBe(false)
    markFailed.mockResolvedValue(true)
  })

  it('drops the dead letter of an earlier attempt once the message is delivered', async () => {
    deliver.mockReset().mockRejectedValueOnce(new Error('blip')).mockResolvedValue(undefined)
    const h = harness()
    await h.ready()
    await h.fire()
    expect(h.values.has('dlq:m1')).toBe(true)
    await h.fire()
    expect(h.values.has('dlq:m1')).toBe(false)
    expect(h.alarm()).toBeNull()
  })

  it('reports success again when the first cancel answer was lost', async () => {
    const h = harness([['msg:later', {
      id: 'later', conversationId: 'c1', mode: 'deliver-by-ref', status: 'pending',
      scheduledAt: Date.now() + 60_000, createdAt: Date.now(),
    }]], false, false)
    await h.ready()
    let calls = 0
    const stub = {
      fetch: async (url: string, init: RequestInit) => {
        const response = await h.scheduler.fetch(new Request(url, init))
        if (++calls === 1) throw new Error('response lost')
        return response
      },
    }
    const env = { DELAYED_MESSAGE_SCHEDULER: { idFromName: (n: string) => n, get: () => stub } } as any
    await expect(cancelBufferedDelivery(env, { messageId: 'later', conversationId: 'c1' })).resolves.toBe(true)
    await expect(cancelBufferedDelivery(env, { messageId: 'later', conversationId: 'c1' })).resolves.toBe(true)
    await expect(cancelBufferedDelivery(env, { messageId: 'other', conversationId: 'c1' })).resolves.toBe(false)
  })

  it('stops once the message is delivered', async () => {
    deliver.mockResolvedValue(undefined)
    const h = harness()
    await h.ready()
    await h.fire()
    expect(h.alarm()).toBeNull()
    expect(h.values.has('msg:m1')).toBe(false)
  })

  it('retains the failed message when every DLQ write fails and stops retrying', async () => {
    vi.useFakeTimers()
    deliver.mockRejectedValue(new Error('infra down'))
    const h = harness([], true)
    await h.ready()
    let runs = 0
    do {
      const firing = h.fire()
      await vi.runAllTimersAsync()
      await firing
      runs++
    } while (h.alarm() !== null && runs < 10)
    expect(runs).toBe(4)
    expect(h.alarm()).toBeNull()
    expect(h.values.has('dlq:m1')).toBe(false)
    expect(h.values.get('msg:m1')).toMatchObject({ status: 'failed', retryCount: 4 })
    await h.restart()
    expect(h.values.get('msg:m1')).toMatchObject({ status: 'failed' })
    expect(h.alarm()).toBeNull()
    // The fallback record stays discoverable: operators see it through /dlq.
    const listed = await (await h.scheduler.fetch(new Request('https://do/dlq'))).json() as { count: number; messages: Array<{ id: string }> }
    expect(listed.messages.map((m) => m.id)).toEqual(['m1'])
    vi.restoreAllMocks()
  })

  it('drops failed copies already in the DLQ and expired DLQ entries on cold start', async () => {
    const day = 86_400_000
    const h = harness([
      ['msg:f1', { id: 'f1', status: 'failed' }],
      ['dlq:f1', { id: 'f1', failedAt: Date.now() }],
      ['msg:f2', { id: 'f2', status: 'failed' }], // DLQ write failed: keep as the only record
      ['dlq:old', { id: 'old', failedAt: Date.now() - 31 * day }],
      // fallback written before failedAt existed: ages from scheduledAt
      ['msg:legacy', { id: 'legacy', status: 'failed', scheduledAt: Date.now() - 31 * day }],
      ['msg:legacy-new', { id: 'legacy-new', status: 'failed', scheduledAt: Date.now() - day }],
    ])
    await h.ready()
    expect(h.values.has('msg:legacy')).toBe(false)
    expect(h.values.has('msg:legacy-new')).toBe(true)
    expect(h.values.has('msg:f1')).toBe(false)
    expect(h.values.has('dlq:f1')).toBe(true)
    expect(h.values.has('msg:f2')).toBe(true)
    expect(h.values.has('dlq:old')).toBe(false)
    expect(h.values.has('msg:m1')).toBe(true)
  })

  it('keeps a fresh catastrophic failure of a long-overdue message when the DLQ write fails', async () => {
    vi.useFakeTimers()
    const day = 86_400_000
    const h = harness([], true)
    await h.ready()
    const logger = { info: vi.fn(), success: vi.fn(), warn: vi.fn(), error: vi.fn(), critical: vi.fn() }
    const storage = h.storage
    const message = { id: 'late', conversationId: 'c1', platform: 'line', status: 'pending', scheduledAt: Date.now() - 31 * day, createdAt: Date.now() - 31 * day } as any
    const failing = handleCatastrophicError(message, new Error('boom'), {
      env: {} as any, storage, doId: 'do-1', pendingMessages: new Map(),
      metrics: { dlqWritesTotal: 0, dlqWriteFailuresTotal: 0 } as any, logger,
    })
    await vi.runAllTimersAsync()
    await failing
    expect(h.values.has('dlq:late')).toBe(false)
    expect(h.values.get('msg:late')).toMatchObject({ status: 'failed', failedAt: Date.now() })
    await restoreState(storage, new Map(), logger)
    expect(h.values.get('msg:late')).toMatchObject({ status: 'failed' })
    vi.restoreAllMocks()
  })

  describe('cancel ownership (requireAgentId)', () => {
    const post = (path: string, body: unknown) =>
      new Request(`https://do${path}`, { method: 'POST', body: JSON.stringify(body) })
    const pendingFor = (agentId: string) => ['msg:own', {
      id: 'own', conversationId: 'c1', agentId, content: 'hi', messageType: 'text', platform: 'line',
      recipientPlatformId: 'U1', status: 'pending', scheduledAt: Date.now() + 60_000, createdAt: Date.now(),
    }] as [string, unknown]

    async function cancel(h: ReturnType<typeof harness>, requireAgentId: string, messageId = 'own') {
      const doo = (h as any).scheduler
      return doo.fetch(post('/cancel', { messageId, requireAgentId }))
    }

    it('lets the scheduling agent cancel, rejects another agent, and rejects an unknown id', async () => {
      const h = harness([pendingFor('7')])
      await h.ready()
      expect((await cancel(h, '8')).status).toBe(403)
      expect((await cancel(h, '7', 'missing')).status).toBe(403)
      expect((await cancel(h, '7')).status).toBe(200)
    })
  })
})

describe('DelayedMessageScheduler error responses', () => {
  it('never serialises a caught error into the 500 body', async () => {
    const h = harness()
    await h.ready()
    h.storage.list = async () => { throw new Error('secret detail') }
    const res = await h.scheduler.fetch(new Request('https://do/dlq'))
    const text = await res.text()
    expect(res.status).toBe(500)
    expect(JSON.parse(text)).toEqual({ success: false, error: 'Internal server error' })
    expect(text).not.toContain('secret detail')
  })

  it('returns 400 with the validation message', async () => {
    const h = harness()
    await h.ready()
    const res = await h.scheduler.fetch(
      new Request('https://do/schedule', { method: 'POST', body: JSON.stringify({}) })
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ success: false, error: 'Missing required fields' })
  })
})
