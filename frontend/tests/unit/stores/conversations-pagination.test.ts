/**
 * 載入更多: appended pages must survive polls, refreshes and re-entering the list,
 * each refresh stays one request, and a new filter starts again at page 1.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import type { Conversation, ConversationListParams } from '@/types'
import { useConversationsStore } from '@/stores/conversations'
import { mergeHead, appendPage, LIST_MAX_PAGE_SIZE, refreshPageSize } from '@/stores/conversations/listMerge'

const mockList = vi.fn()

vi.mock('@/api/conversations', () => ({
  conversationApi: { list: (params: ConversationListParams) => mockList(params) }
}))
vi.mock('@/api/message', () => ({ messageApi: {} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ currentAgent: { id: 'agent-1' } }) }))
vi.mock('@/stores/websocket', () => ({ useWebSocketStore: () => ({ connectionState: 'disconnected' }) }))
vi.mock('@/services/cacheManager', () => ({
  conversationCache: {
    setConversation: vi.fn(),
    getConversationList: vi.fn(() => ({ data: null })),
    setConversationList: vi.fn()
  },
  cacheManager: {}
}))

const row = (n: number, updatedAt = 1000 - n): Conversation =>
  ({ id: `c${n}`, status: 'active', unreadCount: 0, updatedAt }) as Conversation
const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => row(from + i))
const ids = (list: Conversation[]) => list.map(c => c.id)

describe('list merge', () => {
  it('moves a row to the top without losing or duplicating the rows below the head', () => {
    const head = [row(30, 2000), ...rows(1, 19)]
    const merged = mergeHead(rows(1, 40), head, 60, 'open')

    expect(ids(merged)).toEqual(ids([...head, ...rows(20, 29), ...rows(31, 40)]))
  })

  it('drops a row the server no longer returns above an unchanged one', () => {
    const merged = mergeHead(rows(1, 40), [...rows(1, 4), ...rows(6, 21)], 59, 'open')

    expect(ids(merged)).not.toContain('c5')
    expect(merged).toHaveLength(39)
  })

  it('drops rows that left the scope even below the head', () => {
    const loaded = rows(1, 40)
    loaded[29] = { ...row(30), status: 'closed' }

    expect(ids(mergeHead(loaded, rows(1, 20), 59, 'open'))).not.toContain('c30')
  })

  it('keeps only the head when it is the whole list', () => {
    expect(ids(mergeHead(rows(1, 3), rows(2, 3), 2, 'open'))).toEqual(['c2', 'c3'])
  })

  it('appends overlapping pages once', () => {
    expect(ids(appendPage(rows(1, 3), rows(2, 5)))).toEqual(['c1', 'c2', 'c3', 'c4', 'c5'])
  })

  it('never asks for more than the server returns', () => {
    expect(refreshPageSize(500)).toBe(LIST_MAX_PAGE_SIZE)
    expect(refreshPageSize(0)).toBe(20)
  })
})

describe('conversations store pagination', () => {
  // A server list of 50 rows
  const serve = async ({ page = 1, pageSize = 20 }: ConversationListParams) => {
    const start = (page - 1) * pageSize
    return {
      success: true,
      data: { items: rows(1, 50).slice(start, start + pageSize), page, pageSize, total: 50, totalPages: Math.ceil(50 / pageSize) }
    }
  }
  const lastRequest = () => mockList.mock.calls[mockList.mock.calls.length - 1]?.[0]

  beforeEach(() => {
    setActivePinia(createPinia())
    mockList.mockReset()
    mockList.mockImplementation(serve)
  })

  it('keeps the loaded pages through a refresh, a poll and a return to the list, one request each', async () => {
    const store = useConversationsStore()
    // As the view does on mount
    store.setActiveFilters({ scope: 'open' })
    await store.loadWithCache({ scope: 'open' })
    await store.loadMore()

    expect(lastRequest()).toMatchObject({ page: 2, pageSize: 20, scope: 'open' })
    expect(store.conversations).toHaveLength(40)

    for (const refresh of [
      () => store.fetchConversations({ scope: 'open' }),
      () => store.triggerReconnectionSync(),
      () => store.loadWithCache({ scope: 'open' })
    ]) {
      mockList.mockClear()
      await refresh()
      expect(mockList).toHaveBeenCalledTimes(1)
      expect(lastRequest()).toMatchObject({ page: 1, pageSize: 40 })
      expect(ids(store.conversations)).toEqual(ids(rows(1, 40)))
    }

    await store.loadMore()
    expect(store.conversations).toHaveLength(50)
    mockList.mockClear()
    await store.loadMore()
    expect(mockList).not.toHaveBeenCalled()
  })

  it('sends every filter on the first load and on a background refresh', async () => {
    const store = useConversationsStore()
    const filters = { scope: 'open' as const, unassigned: true, search: 'x', tagIds: [3] }
    store.setActiveFilters(filters)

    await store.loadWithCache(filters)
    expect(lastRequest()).toMatchObject(filters)

    mockList.mockClear()
    await store.triggerReconnectionSync()
    expect(lastRequest()).toMatchObject(filters)
  })

  it('starts again at page 1 when the filter changes', async () => {
    const store = useConversationsStore()
    await store.fetchConversations({ scope: 'open' })
    await store.loadMore()

    await store.fetchConversations({ scope: 'all' })

    expect(lastRequest()).toMatchObject({ page: 1, pageSize: 20, scope: 'all' })
    expect(store.conversations).toHaveLength(20)
  })
})
