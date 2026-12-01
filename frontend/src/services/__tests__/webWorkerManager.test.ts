import { expect, it, vi } from 'vitest'

it('dispatches queued work as slots free up and settles every cancelled task', async () => {
  const postMessage = vi.fn()
  let worker!: MockWorker
  class MockWorker {
    postMessage = postMessage
    terminate() {}
    onmessage?: (_event: { data: { type: string; id?: string; result?: string } }) => void
    constructor() {
      worker = this
      globalThis.queueMicrotask(() => this.onmessage?.({ data: { type: 'WORKER_READY' } }))
    }
  }
  vi.stubGlobal('location', new URL('https://example.test/'))
  vi.stubGlobal('Worker', MockWorker)
  try {
    const { WebWorkerManager } = await import('../webWorkerManager')
    const pool = new WebWorkerManager({ maxWorkers: 1 })
    await vi.waitFor(() => expect(pool.isReady.value).toBe(true))
    try {
      const first = pool.processConversations([])
      const second = pool.processConversations([])
      const third = pool.processConversations([])
      const remaining = Promise.allSettled([second, third])
      expect(postMessage).toHaveBeenCalledTimes(1)
      const request = postMessage.mock.calls[0]![0]
      worker.onmessage?.({ data: { ...request, result: 'done' } })
      expect(await first).toBe('done')
      expect(postMessage).toHaveBeenCalledTimes(2)
      pool.cancelAllTasks()
      expect((await remaining).map(result => result.status)).toEqual(['rejected', 'rejected'])
      expect(pool.queueSize.value).toBe(0)
    } finally {
      pool.destroy()
    }
  } finally {
    vi.unstubAllGlobals()
  }
})
