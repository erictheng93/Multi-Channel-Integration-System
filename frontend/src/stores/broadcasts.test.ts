import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useBroadcastsStore } from './broadcasts'

const api = vi.hoisted(() => ({
  createBroadcast: vi.fn(), sendBroadcast: vi.fn(), getBroadcast: vi.fn(), listBroadcasts: vi.fn(),
  listBroadcastRecipients: vi.fn(), previewBroadcastAudience: vi.fn()
}))
vi.mock('@/api/broadcasts', () => api)

describe('broadcasts store send', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('resolves on the server confirmation without waiting for a silent refetch that fails', async () => {
    api.createBroadcast.mockResolvedValue({ id: 'b1' })
    api.sendBroadcast.mockResolvedValue({ status: 'completed' })
    let fail!: (_reason: Error) => void
    api.listBroadcasts.mockReturnValue(new Promise((_resolve, reject) => { fail = reject }))
    api.getBroadcast.mockReturnValue(new Promise(() => {}))
    const store = useBroadcastsStore()

    await expect(store.createAndSend({} as never)).resolves.toEqual({ status: 'completed' })
    expect(store.sending).toBe(false)
    expect(store.loading).toBe(false)

    fail(new Error('no'))
    await Promise.resolve()
    expect(store.error).toBeNull()
  })
})
