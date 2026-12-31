import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

// Mock the APIs first
const mockConversationApi = {
  list: vi.fn(),
  getConversation: vi.fn(),
  getMessages: vi.fn(),
  assignConversation: vi.fn(),
  markAsRead: vi.fn(),
  markAsUnread: vi.fn(),
  closeConversation: vi.fn(),
  reopenConversation: vi.fn(),
  bulkClose: vi.fn(),
  bulkReopen: vi.fn(),
  getStats: vi.fn()
}

const mockMessageApi = {
  list: vi.fn(),
  send: vi.fn(),
  sendMessage: vi.fn(),
  retryMessage: vi.fn(),
  recallMessage: vi.fn()
}

const mockAuthStore = {
  currentAgent: { id: 'agent-1', name: 'Test Agent', role: 'agent' }
}

vi.mock('@/api/conversations', () => ({
  conversationApi: mockConversationApi
}))

vi.mock('@/api/message', () => ({
  messageApi: mockMessageApi
}))

vi.mock('./auth', () => ({
  useAuthStore: () => mockAuthStore
}))

describe('Conversations Store', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
  })

  describe('State Management', () => {
    it('should initialize with empty state', async () => {
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      
      expect(store.conversations).toEqual([])
      expect(store.currentConversation).toBe(null)
      expect(store.messages).toEqual([])
      expect(store.loading).toBe(false)
      expect(store.error).toBe(null)
    })

    it('should initialize with default filters and pagination', async () => {
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      expect(store.filters).toEqual({
        status: undefined,
        platform: undefined,
        teamId: undefined
      })
      expect(store.pagination).toEqual({
        page: 1,
        pageSize: 20,
        total: 0,
        totalPages: 0
      })
    })

    it('should initialize with zero stats', async () => {
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      
      expect(store.stats).toEqual({
        total: 0,
        active: 0,
        assigned: 0,
        pending: 0,
        unreadCount: 0
      })
    })
  })

  describe('Load Conversations', () => {
    it('should load conversations successfully', async () => {
      const mockConversations = [
        { id: 'conv-1', status: 'active', platform: 'line', lastMessage: { content: 'Hello' } },
        { id: 'conv-2', status: 'assigned', platform: 'line', lastMessage: { content: 'Hi' } }
      ]
      const mockResponse = {
        success: true,
        data: {
          items: mockConversations,
          total: 2,
          page: 1,
          pageSize: 20
        }
      }
      
      mockConversationApi.list.mockResolvedValue(mockResponse)
      
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      
      await store.loadConversations()
      
      expect(store.conversations).toEqual(mockConversations)
      expect(store.pagination.total).toBe(2)
      expect(store.loading).toBe(false)
      expect(store.error).toBe(null)
    })

    it('should pass search parameter to API when set', async () => {
      const mockResponse = {
        success: true,
        data: []
      }
      mockConversationApi.list.mockResolvedValue(mockResponse)

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      // Set search filter
      store.filters.search = 'test customer'
      await store.loadConversations()

      // Verify API was called with search param
      const callArgs = mockConversationApi.list.mock.calls[0]?.[0] || {}
      expect(callArgs.search).toBe('test customer')
    })

    it('should pass tagIds parameter to API when set', async () => {
      const mockResponse = {
        success: true,
        data: []
      }
      mockConversationApi.list.mockResolvedValue(mockResponse)

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      // Set tagIds filter
      store.filters.tagIds = [1, 2, 3]
      await store.loadConversations()

      // Verify API was called with tagIds param
      const callArgs = mockConversationApi.list.mock.calls[0]?.[0] || {}
      expect(callArgs.tagIds).toEqual([1, 2, 3])
    })

    it('should pass unassigned=true (not teamId) for the unassigned lane', async () => {
      mockConversationApi.list.mockResolvedValue({ success: true, data: [] })

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      store.filters.unassigned = true
      await store.loadConversations()

      const callArgs = mockConversationApi.list.mock.calls[0]?.[0] || {}
      expect(callArgs.unassigned).toBe(true)
      expect(callArgs.teamId).toBeUndefined()
    })

    it('should not pass empty tagIds to API', async () => {
      const mockResponse = {
        success: true,
        data: []
      }
      mockConversationApi.list.mockResolvedValue(mockResponse)

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      // Set empty tagIds
      store.filters.tagIds = []
      await store.loadConversations()

      const callArgs = mockConversationApi.list.mock.calls[0]?.[0] || {}
      expect(callArgs.tagIds).toBeUndefined()
    })

    it('should not pass empty search to API', async () => {
      const mockResponse = {
        success: true,
        data: []
      }
      mockConversationApi.list.mockResolvedValue(mockResponse)

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      // search is not set (undefined)
      await store.loadConversations()

      const callArgs = mockConversationApi.list.mock.calls[0]?.[0] || {}
      expect(callArgs.search).toBeUndefined()
    })

    it('should handle load conversations failure', async () => {
      const mockResponse = {
        success: false,
        error: 'Failed to load conversations'
      }
      
      mockConversationApi.list.mockResolvedValue(mockResponse)
      
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      
      await store.loadConversations()
      
      expect(store.conversations).toEqual([])
      expect(store.error).toBe('Failed to load conversations')
      expect(store.loading).toBe(false)
    })
  })

  describe('Messages Management', () => {
    it('should load messages successfully', async () => {
      const mockMessages = [
        { id: 'msg-1', content: 'Hello', createdAt: '2024-01-01T10:00:00Z' },
        { id: 'msg-2', content: 'Hi there', createdAt: '2024-01-01T10:01:00Z' }
      ]
      const mockResponse = { success: true, data: mockMessages }
      
      mockMessageApi.list.mockResolvedValue(mockResponse)
      
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      
      await store.loadMessages('conv-1')
      
      expect(store.messages).toEqual(mockMessages)
      expect(store.messagesLoading).toBe(false)
      expect(mockMessageApi.list).toHaveBeenCalledWith('conv-1')
    })

    it('should not send message without current conversation', async () => {
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      
      await store.sendMessage('', 'Test message')
      
      expect(mockMessageApi.send).not.toHaveBeenCalled()
      expect(store.error).toBe('沒有選擇對話')
    })
  })

  describe('Conversation Actions', () => {
    // Note: Individual assignment (assignConversation) is deprecated
    // Testing team-based assignment instead
    it('should assign conversation to team successfully', async () => {
      const teamId = 1
      const mockConversationData = {
        success: true,
        data: {
          id: 'conv-1',
          userId: '1',
          status: 'assigned' as const,
          assignedTeamId: teamId,
          platform: 'line' as const,
          createdAt: Date.now(),
          lastMessageAt: Date.now()
        }
      }
      mockConversationApi.assignConversation.mockResolvedValue(mockConversationData)

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      const result = await store.assignConversationToTeam('conv-1', teamId, 'Test Team')

      expect(result).toBe(true)
      expect(mockConversationApi.assignConversation).toHaveBeenCalledWith('conv-1', { teamId })
    })

    it('should return false for deprecated individual assignment', async () => {
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      const result = await store.assignConversation('conv-1', 'agent-2')

      expect(result).toBe(false)
    })

    // Note: closeConversation test removed - status cleanup

    it('should mark conversation as unread and apply the returned unread count', async () => {
      mockConversationApi.markAsUnread.mockResolvedValue({
        success: true,
        data: { unreadCount: 3 }
      })

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      store.setConversations([
        { id: 'conv-1', userId: '1', status: 'active', platform: 'line', unreadCount: 0, lastMessageAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now() }
      ] as never)

      const result = await store.markAsUnread('conv-1')

      expect(result).toBe(true)
      expect(mockConversationApi.markAsUnread).toHaveBeenCalledWith('conv-1')
      expect(store.conversations[0]?.unreadCount).toBe(3)
    })

    it('should return false when mark as unread fails', async () => {
      mockConversationApi.markAsUnread.mockResolvedValue({
        success: false,
        error: 'Permission denied'
      })

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      const result = await store.markAsUnread('conv-1')

      expect(result).toBe(false)
    })

    it('should return false for an empty conversation id without calling the API', async () => {
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      const result = await store.markAsUnread('')

      expect(result).toBe(false)
      expect(mockConversationApi.markAsUnread).not.toHaveBeenCalled()
    })

    it('should mark as unread with a floored count of 1 when the agent sent the last message', async () => {
      // Backend floors the manual unread override at 1 even when the derived
      // count is 0 (agent replied last)
      mockConversationApi.markAsUnread.mockResolvedValue({
        success: true,
        data: { unreadCount: 1 }
      })

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      store.setConversations([
        { id: 'conv-1', userId: '1', status: 'active', platform: 'line', unreadCount: 0, lastMessageAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now() }
      ] as never)

      const result = await store.markAsUnread('conv-1')

      expect(result).toBe(true)
      expect(store.conversations[0]?.unreadCount).toBe(1)
    })

    it('should defensively floor a stale backend response of 0 to 1 instead of failing', async () => {
      mockConversationApi.markAsUnread.mockResolvedValue({
        success: true,
        data: { unreadCount: 0 }
      })

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      store.setConversations([
        { id: 'conv-1', userId: '1', status: 'active', platform: 'line', unreadCount: 0, lastMessageAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now() }
      ] as never)

      const result = await store.markAsUnread('conv-1')

      expect(result).toBe(true)
      expect(store.conversations[0]?.unreadCount).toBe(1)
      expect(store.error).toBeNull()
    })
  })

  describe('Re-entering the list (loadWithCache)', () => {
    it('does not resurrect a mark-read from the persisted list cache within 30 s', async () => {
      // The global setup stubs localStorage as a no-op; a reload test needs one that keeps data.
      const store_ = new Map<string, string>()
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store_.get(k) ?? null,
        setItem: (k: string, v: string) => { store_.set(k, v) },
        removeItem: (k: string) => { store_.delete(k) },
        clear: () => store_.clear(),
        key: (i: number) => [...store_.keys()][i] ?? null,
        get length() { return store_.size }
      })
      vi.resetModules()

      const serverList = [{ id: 'conv-1', status: 'active', platform: 'line', unreadCount: 3 }]
      mockConversationApi.list.mockImplementation(async () => ({
        success: true,
        data: { items: serverList.map(c => ({ ...c })), total: 1, page: 1, pageSize: 20 }
      }))
      mockConversationApi.markAsRead.mockImplementation(async () => {
        serverList[0]!.unreadCount = 0
        return { success: true }
      })

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()

      await store.loadWithCache({})          // first visit: list cached with unread 3
      await store.markAsRead('conv-1')       // server and memory: unread 0
      expect(store.conversations[0]?.unreadCount).toBe(0)

      // F5 a few seconds later: fresh module graph, cacheManager re-reads localStorage
      vi.resetModules()
      setActivePinia(createPinia())
      const reloaded = (await import('./conversations')).useConversationsStore()
      await reloaded.loadWithCache({})
      expect(reloaded.conversations[0]?.unreadCount).toBe(0)
      expect(mockConversationApi.list).toHaveBeenCalledTimes(2)
      vi.unstubAllGlobals()
    })
  })

  describe('Close rollback unread restoration', () => {
    const makeConv = (id: string, unreadCount: number) => ({
      id, userId: '1', status: 'active', platform: 'line', unreadCount,
      lastMessageAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now()
    })
    const customerMessage = { content: 'hi', senderType: 'customer' as const }

    it('restores previous backlog plus realtime delta when single close fails (5 -> 0 -> +1 -> 6)', async () => {
      let rejectClose: (_reason: Error) => void = () => undefined
      mockConversationApi.closeConversation.mockReturnValue(new Promise((_, reject) => { rejectClose = reject }))

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      store.setConversations([makeConv('conv-1', 5)] as never)

      const pending = store.setConversationClosed('conv-1', true)
      expect(store.conversations[0]?.unreadCount).toBe(0)

      store.updateConversationFromWebSocketMessage('conv-1', customerMessage)
      expect(store.conversations[0]?.unreadCount).toBe(1)

      rejectClose(new Error('network'))
      expect(await pending).toBe(false)
      expect(store.conversations[0]?.status).toBe('active')
      expect(store.conversations[0]?.unreadCount).toBe(6)
    })

    it('restores the saved count unchanged when no realtime message arrived', async () => {
      mockConversationApi.closeConversation.mockResolvedValue({ success: false, error: 'nope' })

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      store.setConversations([makeConv('conv-1', 5)] as never)

      expect(await store.setConversationClosed('conv-1', true)).toBe(false)
      expect(store.conversations[0]?.unreadCount).toBe(5)
    })

    it('restores previous backlog plus realtime delta when bulk close fails (5 -> 0 -> +1 -> 6)', async () => {
      let rejectBulk: (_reason: Error) => void = () => undefined
      mockConversationApi.bulkClose.mockReturnValue(new Promise((_, reject) => { rejectBulk = reject }))

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      store.setConversations([makeConv('conv-1', 5), makeConv('conv-2', 2)] as never)

      const pending = store.bulkSetConversationsClosed(['conv-1', 'conv-2'], true)
      expect(store.conversations.map(c => c.unreadCount)).toEqual([0, 0])

      store.updateConversationFromWebSocketMessage('conv-1', customerMessage)

      rejectBulk(new Error('network'))
      expect(await pending).toBeNull()
      const byId = Object.fromEntries(store.conversations.map(c => [c.id, c.unreadCount]))
      expect(byId['conv-1']).toBe(6)
      expect(byId['conv-2']).toBe(2)
    })
  })

  describe('Unread refresh after reopen (stale response guard)', () => {
    const closedConv = {
      id: 'conv-1', userId: '1', status: 'closed', platform: 'line', unreadCount: 0,
      lastMessageAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now()
    }
    const flush = () => new Promise(resolve => setTimeout(resolve, 0))

    // Reopens conv-1 and leaves the unread refresh GET pending until the returned resolver is called
    const reopenWithPendingRefresh = async () => {
      let resolveGet: (_value: unknown) => void = () => undefined
      mockConversationApi.reopenConversation.mockResolvedValue({ success: true, data: { status: 'active' } })
      mockConversationApi.getConversation.mockReturnValue(new Promise(resolve => { resolveGet = resolve }))

      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      store.setConversations([{ ...closedConv }] as never)

      expect(await store.setConversationClosed('conv-1', false)).toBe(true)
      expect(mockConversationApi.getConversation).toHaveBeenCalledWith('conv-1')
      const respond = async (unreadCount: number) => {
        resolveGet({ success: true, data: { id: 'conv-1', status: 'active', unreadCount } })
        await flush()
      }
      return { store, respond }
    }

    it('keeps 0 when the agent marks it read while the refresh is in flight', async () => {
      mockConversationApi.markAsRead.mockResolvedValue({ success: true })
      const { store, respond } = await reopenWithPendingRefresh()

      expect(await store.markAsRead('conv-1')).toBe(true)
      await respond(4)

      expect(store.conversations[0]?.unreadCount).toBe(0)
    })

    it('does not apply a stale count over a WebSocket increment made while the refresh is in flight', async () => {
      const { store, respond } = await reopenWithPendingRefresh()

      store.updateConversationFromWebSocketMessage('conv-1', { content: 'hi', senderType: 'customer' })
      expect(store.conversations[0]?.unreadCount).toBe(1)
      await respond(3)

      expect(store.conversations[0]?.unreadCount).toBe(1)
    })

    it('applies the refreshed count when nothing changed in between', async () => {
      const { store, respond } = await reopenWithPendingRefresh()

      await respond(4)

      expect(store.conversations[0]?.unreadCount).toBe(4)
    })
  })

  describe('Wait marker (awaitingSince) comes from the backend event', () => {
    const base = { id: 'conv-1', status: 'active', unreadCount: 0, firstResponseAt: 1 }
    const cases: Array<[string, string | null, Record<string, unknown>, string | null]> = [
      ['takes the marker the backend sent', null, { senderType: 'customer', content: '請問價格？', awaitingSince: '2026-10-29T10:00:00.000Z' }, '2026-10-29T10:00:00.000Z'],
      // #223: a first-contact thanks still waits; the list used to guess 已回覆
      ['a first-contact sign-off keeps the backend wait', null, { senderType: 'customer', content: '謝謝', awaitingSince: '2026-10-29T10:00:00.000Z' }, '2026-10-29T10:00:00.000Z'],
      // #223: a reply in the recall window is not sent yet, so the backend marker stands
      ['a reply still in the recall window keeps the wait', '2026-10-01T00:00:00.000Z', { senderType: 'agent', content: '好的', awaitingSince: '2026-10-01T00:00:00.000Z' }, '2026-10-01T00:00:00.000Z'],
      ['a delivered reply clears it', '2026-10-01T00:00:00.000Z', { senderType: 'agent', content: '好的', awaitingSince: null }, null],
      ['an event without the marker leaves the row alone', '2026-10-01T00:00:00.000Z', { senderType: 'agent', content: '好的' }, '2026-10-01T00:00:00.000Z']
    ]
    it.each(cases)('%s', async (_label, before, message, expected) => {
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      store.setConversations([{ ...base, awaitingSince: before }] as never)
      store.updateConversationFromWebSocketMessage('conv-1', message as never)
      expect(store.conversations[0]?.awaitingSince).toBe(expected)
    })

    it('an auto-reply does not count as the first human reply', async () => {
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      store.setConversations([{ ...base, firstResponseAt: null, awaitingSince: null }] as never)
      store.updateConversationFromWebSocketMessage('conv-1', { senderType: 'agent', senderId: 'auto-reply', content: '已收到' } as never)
      expect(store.conversations[0]?.firstResponseAt).toBeNull()
    })
  })

  describe('Optimistic mark read / unread and bulk reopen', () => {
    const row = (unreadCount: number, status = 'active') => ({
      id: 'conv-1', userId: '1', status, platform: 'line', unreadCount,
      lastMessageAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now()
    })
    const deferred = () => {
      let resolve: (_value: unknown) => void = () => undefined
      const promise = new Promise(done => { resolve = done })
      return { promise, resolve }
    }
    const setup = async (conv: ReturnType<typeof row>) => {
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      store.setConversations([conv] as never)
      return store
    }
    const message = { content: 'hi', senderType: 'customer' as const }

    it('zeroes before the response and adds new arrivals back on failure', async () => {
      const request = deferred()
      mockConversationApi.markAsRead.mockReturnValue(request.promise)
      const store = await setup(row(5))

      const pending = store.markAsRead('conv-1')
      expect(store.conversations[0]?.unreadCount).toBe(0)
      store.updateConversationFromWebSocketMessage('conv-1', message)
      request.resolve({ success: false })

      expect(await pending).toBe(false)
      expect(store.conversations[0]?.unreadCount).toBe(6)
    })

    it('keeps a message that arrived during a successful mark read', async () => {
      const request = deferred()
      mockConversationApi.markAsRead.mockReturnValue(request.promise)
      const store = await setup(row(5))

      const pending = store.markAsRead('conv-1')
      store.updateConversationFromWebSocketMessage('conv-1', message)
      request.resolve({ success: true })
      await pending

      expect(store.conversations[0]?.unreadCount).toBe(1)
    })

    it('shows unread before the response and rolls back on throw', async () => {
      mockConversationApi.markAsUnread.mockRejectedValue(new Error('network'))
      const store = await setup(row(0))

      const pending = store.markAsUnread('conv-1')
      expect(store.conversations[0]?.unreadCount).toBe(1)

      expect(await pending).toBe(false)
      expect(store.conversations[0]?.unreadCount).toBe(0)
    })

    it('ignores an older mark read that fails after a newer mark unread', async () => {
      const request = deferred()
      mockConversationApi.markAsRead.mockReturnValue(request.promise)
      mockConversationApi.markAsUnread.mockResolvedValue({ success: true, data: { unreadCount: 1 } })
      const store = await setup(row(5))

      const read = store.markAsRead('conv-1')
      await store.markAsUnread('conv-1')
      request.resolve({ success: false })
      await read

      expect(store.conversations[0]?.unreadCount).toBe(1)
    })

    it('failed bulk reopen leaves a newer status alone', async () => {
      const request = deferred()
      mockConversationApi.bulkReopen.mockReturnValue(request.promise)
      const store = await setup(row(0, 'closed'))

      const pending = store.bulkSetConversationsClosed(['conv-1'], false)
      store.updateConversationStatus('conv-1', { status: 'assigned' })
      request.resolve({ success: false })
      await pending

      expect(store.conversations[0]?.status).toBe('assigned')
    })
  })

  describe('Statistics', () => {
    it('should load stats successfully', async () => {
      const mockStats = {
        total: 100,
        active: 30,
        assigned: 50,
        pending: 20,
        unreadCount: 15
      }
      const mockResponse = { success: true, data: mockStats }
      
      mockConversationApi.getStats.mockResolvedValue(mockResponse)
      
      const { useConversationsStore } = await import('./conversations')
      const store = useConversationsStore()
      
      await store.loadStats()
      
      expect(store.stats).toEqual(mockStats)
    })
  })
})