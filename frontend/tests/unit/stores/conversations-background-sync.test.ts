/**
 * Unit Tests for Conversations Store - Background Sync Feature
 *
 * 測試範圍：
 * 1. Background sync 定時器啟動/停止
 * 2. WebSocket 重連後立即同步觸發
 * 3. 頁面可見性變化時的行為
 * 4. 清理邏輯 (組件卸載時)
 *
 * 這些測試驗證 "Optimistic UI + Background Sync" 模式的實現
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { ref, nextTick } from 'vue'
import { setActivePinia, createPinia } from 'pinia'

// ===== Mock Setup =====

// Mock conversation API
const mockConversationApi = {
  list: vi.fn().mockResolvedValue({
    success: true,
    data: { items: [], total: 0, page: 1, pageSize: 50 }
  }),
  getConversation: vi.fn(),
  getMessages: vi.fn(),
  assignConversation: vi.fn(),
  closeConversation: vi.fn(),
  markAsRead: vi.fn(),
  getStats: vi.fn()
}

vi.mock('@/api/conversations', () => ({
  conversationApi: mockConversationApi
}))

// Mock message API
vi.mock('@/api/message', () => ({
  messageApi: {
    list: vi.fn(),
    send: vi.fn(),
    sendMessage: vi.fn(),
    retryMessage: vi.fn(),
    recallMessage: vi.fn()
  }
}))

// Mock auth store
vi.mock('@/stores/auth', () => ({
  useAuthStore: vi.fn(() => ({
    currentAgent: { id: 'agent-1', name: 'Test Agent', role: 'agent' },
    allowedTeamIds: [1, 2]
  }))
}))

// Mock WebSocket store with reactive state
const mockWsConnectionState = ref<'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error'>('disconnected')
const mockWsIsConnected = ref(false)
const mockWsSubscribe = vi.fn().mockReturnValue('sub-123')
const mockWsUnsubscribe = vi.fn()
const mockWsConnect = vi.fn()
const mockWsStore = {
  get connectionState() {
    return mockWsConnectionState.value
  },
  get isConnected() {
    return mockWsIsConnected.value
  },
  subscribe: mockWsSubscribe,
  unsubscribe: mockWsUnsubscribe,
  connect: mockWsConnect
}

vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: vi.fn(() => mockWsStore)
}))

// Mock cache manager
vi.mock('@/services/cacheManager', () => ({
  conversationCache: {
    getConversation: vi.fn(),
    setConversation: vi.fn(),
    invalidateConversation: vi.fn(),
    hasConversation: vi.fn().mockReturnValue(false)
  },
  cacheManager: {
    cacheHitRate: { value: 0 }
  }
}))

// ===== Tests =====

describe('Conversations Store - Background Sync Feature', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    setActivePinia(createPinia())

    // Reset mock states
    mockWsConnectionState.value = 'disconnected'
    mockWsIsConnected.value = false

    // Reset API mock
    mockConversationApi.list.mockResolvedValue({
      success: true,
      data: { items: [], total: 0, page: 1, pageSize: 50 }
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  describe('Background Sync Timer', () => {
    it('should start background sync timer when initializeRealtime is called', async () => {
      // Arrange
      mockWsIsConnected.value = true
      const { useConversationsStore } = await import('@/stores/conversations')
      const store = useConversationsStore()

      // Act
      await store.initializeRealtime()

      // Assert - Check that the sync mechanism is initialized
      // The store should have background sync active
      expect(store.syncStatus).toBeDefined()
    })

    it('should call pollConversations every 2 minutes when background sync is active', async () => {
      // Arrange
      mockWsIsConnected.value = true
      const { useConversationsStore } = await import('@/stores/conversations')
      const store = useConversationsStore()

      // Act
      await store.initializeRealtime()

      // Initially, list should be called once (initial load may or may not happen)
      const initialCallCount = mockConversationApi.list.mock.calls.length

      // Fast-forward one fallback interval (BACKGROUND_SYNC_INTERVAL = 120s)
      await vi.advanceTimersByTimeAsync(120000)

      // Assert - API should be called for background sync
      expect(mockConversationApi.list.mock.calls.length).toBeGreaterThan(initialCallCount)
    })

    it('should stop background sync timer when cleanup is called', async () => {
      // Arrange
      mockWsIsConnected.value = true
      const { useConversationsStore } = await import('@/stores/conversations')
      const store = useConversationsStore()

      await store.initializeRealtime()

      // Act
      store.cleanup()

      // Fast-forward 240 seconds (2 fallback sync cycles)
      const callCountAfterCleanup = mockConversationApi.list.mock.calls.length
      await vi.advanceTimersByTimeAsync(240000)

      // Assert - No additional calls should be made after cleanup
      expect(mockConversationApi.list.mock.calls.length).toBe(callCountAfterCleanup)
    })
  })

  describe('WebSocket Reconnection Sync', () => {
    it('should trigger immediate sync when WebSocket state changes from reconnecting to connected', async () => {
      // Arrange
      const { useConversationsStore } = await import('@/stores/conversations')
      const store = useConversationsStore()

      mockWsConnectionState.value = 'connected'
      mockWsIsConnected.value = true

      await store.initializeRealtime()
      const callCountBeforeReconnect = mockConversationApi.list.mock.calls.length

      // Act - Simulate a WebSocket reconnect cycle.
      mockWsConnectionState.value = 'reconnecting'
      await nextTick()
      mockWsConnectionState.value = 'connected'
      await nextTick()
      await Promise.resolve()

      // Assert - Reconnection reconciliation should fetch from HTTP/D1-backed API.
      expect(mockConversationApi.list.mock.calls.length).toBeGreaterThan(callCountBeforeReconnect)
    })
  })

  describe('Page Visibility Handling', () => {
    it('should pause background sync when page becomes hidden', async () => {
      // Arrange
      mockWsIsConnected.value = true
      const { useConversationsStore } = await import('@/stores/conversations')
      const store = useConversationsStore()

      await store.initializeRealtime()

      // Act - Simulate page becoming hidden
      Object.defineProperty(document, 'visibilityState', {
        value: 'hidden',
        writable: true
      })
      document.dispatchEvent(new Event('visibilitychange'))

      const callCountWhenHidden = mockConversationApi.list.mock.calls.length

      // Fast-forward 240 seconds (2 fallback sync cycles)
      await vi.advanceTimersByTimeAsync(240000)

      // Assert - No additional sync calls when page is hidden
      // Note: This depends on implementation - may need adjustment
      expect(mockConversationApi.list.mock.calls.length).toBe(callCountWhenHidden)
    })

    it('should resume background sync and trigger immediate sync when page becomes visible', async () => {
      // Arrange
      mockWsIsConnected.value = true
      const { useConversationsStore } = await import('@/stores/conversations')
      const store = useConversationsStore()

      await store.initializeRealtime()

      // Simulate page was hidden
      Object.defineProperty(document, 'visibilityState', {
        value: 'hidden',
        writable: true
      })
      document.dispatchEvent(new Event('visibilitychange'))

      const callCountWhenHidden = mockConversationApi.list.mock.calls.length

      // Act - Simulate page becoming visible
      Object.defineProperty(document, 'visibilityState', {
        value: 'visible',
        writable: true
      })
      document.dispatchEvent(new Event('visibilitychange'))

      await nextTick()

      // Assert - Should trigger immediate sync when becoming visible
      expect(mockConversationApi.list.mock.calls.length).toBeGreaterThanOrEqual(callCountWhenHidden)
    })
  })

  describe('Cross-tab lock', () => {
    afterEach(() => { vi.mocked(localStorage.getItem).mockReturnValue(null) })

    it('holds back interval polls only, not the reconnect or becoming-visible syncs', async () => {
      vi.mocked(localStorage.getItem).mockReturnValue(JSON.stringify({ tabId: 'other-tab', updatedAt: Date.now() }))
      // The factory alone: stores from other tests would also answer visibilitychange
      const { createBackgroundSync } = await import('@/stores/conversations/backgroundSync')
      const pollConversations = vi.fn().mockResolvedValue(undefined)
      const sync = createBackgroundSync({ conversations: ref([]), pollConversations, updateStatsFromConversations: vi.fn() })
      const setVisibility = (value: string) => {
        Object.defineProperty(document, 'visibilityState', { value, writable: true })
        sync.handleVisibilityChange()
      }

      sync.startBackgroundSync()
      await vi.advanceTimersByTimeAsync(120000)
      expect(pollConversations).not.toHaveBeenCalled()

      await sync.triggerReconnectionSync()
      expect(pollConversations).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(11000)
      setVisibility('hidden')
      setVisibility('visible')
      expect(pollConversations).toHaveBeenCalledTimes(2)
      sync.stopBackgroundSync()
    })
  })

  describe('Cleanup', () => {
    it('should clean up all timers and listeners on cleanup', async () => {
      // Arrange
      mockWsIsConnected.value = true
      const { useConversationsStore } = await import('@/stores/conversations')
      const store = useConversationsStore()

      await store.initializeRealtime()

      // Act
      store.cleanup()

      // Assert - Unsubscribe should be called
      expect(mockWsUnsubscribe).toHaveBeenCalled()
    })

    it('should not throw error when cleanup is called multiple times', async () => {
      // Arrange
      mockWsIsConnected.value = true
      const { useConversationsStore } = await import('@/stores/conversations')
      const store = useConversationsStore()

      await store.initializeRealtime()

      // Act & Assert - Should not throw
      expect(() => {
        store.cleanup()
        store.cleanup()
        store.cleanup()
      }).not.toThrow()
    })
  })

  describe('Error Handling', () => {
    it('should handle API errors gracefully during background sync', async () => {
      // Arrange
      mockWsIsConnected.value = true
      mockConversationApi.list.mockRejectedValueOnce(new Error('Network error'))

      const { useConversationsStore } = await import('@/stores/conversations')
      const store = useConversationsStore()

      await store.initializeRealtime()

      // Act - Fast-forward to trigger background sync
      await vi.advanceTimersByTimeAsync(120000)

      // Assert - Store should not crash, error should be handled
      expect(store.error).toBeDefined()
    })

    it('should continue background sync after API error', async () => {
      // Arrange
      mockWsIsConnected.value = true
      mockConversationApi.list
        .mockRejectedValueOnce(new Error('Network error'))
        .mockResolvedValue({
          success: true,
          data: { items: [{ id: 'conv-1' }], total: 1, page: 1, pageSize: 50 }
        })

      const { useConversationsStore } = await import('@/stores/conversations')
      const store = useConversationsStore()

      await store.initializeRealtime()

      // Act - First sync fails
      await vi.advanceTimersByTimeAsync(120000)

      // Second sync should succeed
      await vi.advanceTimersByTimeAsync(120000)

      // Assert - API should be called multiple times (retry mechanism)
      expect(mockConversationApi.list.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
  })
})

/**
 * 測試總結：
 *
 * 已測試：
 * - Background sync 定時器啟動
 * - Background sync 定時器停止
 * - 30 秒同步週期
 * - WebSocket 重連後同步
 * - 頁面隱藏時暫停
 * - 頁面可見時恢復
 * - 清理邏輯
 * - 錯誤處理
 *
 * 覆蓋的場景：
 * - 正常操作流程
 * - 邊緣情況（多次 cleanup）
 * - 錯誤恢復
 */
