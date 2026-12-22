import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useBroadcastsStore } from '@/stores/broadcasts'
import { createBroadcast, getBroadcast, listBroadcasts, previewBroadcastAudience, sendBroadcast } from '@/api/broadcasts'
import type * as BroadcastsApi from '@/api/broadcasts'

vi.mock('@/api/broadcasts', async (importOriginal) => {
  const actual = await importOriginal<typeof BroadcastsApi>()
  return {
    ...actual,
    previewBroadcastAudience: vi.fn(),
    createBroadcast: vi.fn(),
    sendBroadcast: vi.fn(),
    getBroadcast: vi.fn(),
    listBroadcasts: vi.fn()
  }
})

describe('useBroadcastsStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
  })

  it('keeps only the latest preview response in state', async () => {
    const firstPreview = {
      total: 1,
      byPlatform: { line: 1, facebook: 0 },
      sendable: 1,
      skipped: []
    }
    const secondPreview = {
      total: 2,
      byPlatform: { line: 2, facebook: 0 },
      sendable: 2,
      skipped: []
    }

    let resolveFirst: (_value: typeof firstPreview) => void = () => {}
    vi.mocked(previewBroadcastAudience)
      .mockReturnValueOnce(new Promise((resolve) => {
        resolveFirst = resolve
      }))
      .mockResolvedValueOnce(secondPreview)

    const store = useBroadcastsStore()
    const firstRequest = store.fetchPreview({ tagIds: [1] })
    await store.fetchPreview({ tagIds: [2] })
    resolveFirst(firstPreview)
    await firstRequest

    expect(store.preview).toEqual(secondPreview)
    expect(store.previewTagId).toBe(2)
  })

  // The compose card defers upload cleanup until onCreateSettled, so it must fire exactly once
  // per create request: true after create succeeds (even if send then fails), false if it fails.
  it('acknowledges creation only once the broadcast exists', async () => {
    const input = { title: 't', content: 'c', tagIds: [1], attachments: [] }
    const store = useBroadcastsStore()

    vi.mocked(createBroadcast).mockRejectedValueOnce(new Error('create failed'))
    const notCreated = vi.fn()
    await expect(store.createAndSend(input, notCreated)).rejects.toThrow('create failed')
    expect(notCreated).toHaveBeenCalledExactlyOnceWith(false)

    vi.mocked(createBroadcast).mockResolvedValueOnce({ id: 'b1' } as never)
    vi.mocked(sendBroadcast).mockRejectedValueOnce(new Error('send failed'))
    const created = vi.fn()
    await expect(store.createAndSend(input, created)).rejects.toThrow('send failed')
    expect(created).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('resends the created broadcast instead of creating a second one', async () => {
    const input = { title: 't', content: 'c', tagIds: [1], attachments: [] }
    const store = useBroadcastsStore()
    vi.mocked(listBroadcasts).mockResolvedValue({ items: [] } as never)
    vi.mocked(createBroadcast).mockResolvedValueOnce({ id: 'b1' } as never)
    vi.mocked(sendBroadcast)
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ status: 'completed', sentCount: 1 } as never)
    vi.mocked(getBroadcast).mockResolvedValue({ id: 'b1', status: 'draft' } as never)

    await expect(store.createAndSend(input)).rejects.toThrow('timeout')
    const onCreateSettled = vi.fn()
    await expect(store.createAndSend(input, onCreateSettled)).resolves.toMatchObject({ status: 'completed' })

    expect(createBroadcast).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendBroadcast).mock.calls).toEqual([['b1'], ['b1']])
    expect(onCreateSettled).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('sends nothing when the first attempt already reached the server, and drops an edited draft', async () => {
    const input = { title: 't', content: 'c', tagIds: [1], attachments: [] }
    const store = useBroadcastsStore()
    vi.mocked(listBroadcasts).mockResolvedValue({ items: [] } as never)
    vi.mocked(createBroadcast)
      .mockResolvedValueOnce({ id: 'b1' } as never)
      .mockResolvedValueOnce({ id: 'b2' } as never)
      .mockResolvedValueOnce({ id: 'b3' } as never)
    vi.mocked(sendBroadcast).mockRejectedValue(new Error('timeout'))
    vi.mocked(getBroadcast).mockResolvedValue({ id: 'b1', status: 'completed' } as never)

    await expect(store.createAndSend(input)).rejects.toThrow()
    await expect(store.createAndSend(input)).resolves.toMatchObject({ status: 'completed' })
    expect(sendBroadcast).toHaveBeenCalledTimes(1)

    await expect(store.createAndSend(input)).rejects.toThrow()
    await expect(store.createAndSend({ ...input, content: 'edited' })).rejects.toThrow()
    expect(vi.mocked(sendBroadcast).mock.calls.map(([id]) => id)).toEqual(['b1', 'b2', 'b3'])
  })
})
