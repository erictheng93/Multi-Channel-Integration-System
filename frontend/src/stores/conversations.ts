import { defineStore } from 'pinia'
import { ref, computed, watch, type WatchStopHandle } from 'vue'
import type { Conversation, ConversationFilters, Message, Platform, PaginatedResponse, CustomerUpdatedPayload } from '@/types'
import { conversationApi } from '@/api/conversations'
import { AUTO_REPLY_SENDER_ID } from '@shared/api-contracts'
import { messageApi } from '@/api/message'
import { useAuthStore } from './auth'
import { translateError } from '@/utils/error-handler'
import { conversationCache } from '@/services/cacheManager'
// CONVERSATION_STATUS used by sub-modules (realtimeHandler, assignmentActions), not directly here
import { useWebSocketStore, type SubscriptionId } from './websocket'

// Sub-module imports
import type { SyncStatus, TransferredConversationState, ReceivedConversationState } from './conversations/types'
import { applyCustomerUpdate, hasConversationChanged, computeStatsFromConversations } from './conversations/helpers'
import { createRealtimeHandler } from './conversations/realtimeHandler'
import { createAssignmentActions } from './conversations/assignmentActions'
import { createBackgroundSync } from './conversations/backgroundSync'
import { createCacheStrategy } from './conversations/cacheStrategy'
import { buildListParams, createListWindow, LIST_PAGE_SIZE } from './conversations/listMerge'
import { createLogger } from '@/utils/logger'

const frontendLogger = createLogger('conversations')

export const useConversationsStore = defineStore('conversations', () => {
  // ═══════════════════════════════════════════════════════════════════
  // State
  // ═══════════════════════════════════════════════════════════════════
  const conversations = ref<Conversation[]>([])
  const currentConversation = ref<Conversation | null>(null)
  const messages = ref<Message[]>([])

  // Transferred conversation state - tracks when a conversation is transferred AWAY while viewing
  const transferredConversation = ref<TransferredConversationState | null>(null)
  // Received conversation state - tracks when a conversation is transferred INTO the user's team while viewing
  const receivedConversation = ref<ReceivedConversationState | null>(null)

  // Enhanced loading states for smooth UX
  const loading = ref(false) // Initial load
  const refreshing = ref(false) // User refresh
  const updating = ref(false) // Background updates
  const loadingMore = ref(false) // Pagination

  const error = ref<string | null>(null)
  // Persistent list-load failure. Unlike `error` (toast, auto-cleared after 5s) this
  // stays until the next load attempt starts or succeeds, so the list view can show
  // a failure state instead of the misleading empty state.
  const loadError = ref<string | null>(null)
  const messagesLoading = ref(false)
  const sendingMessage = ref(false)
  const optimisticMessages = ref<Message[]>([])

  // Performance tracking
  const lastUpdateTime = ref<Date | null>(null)
  const updateCount = ref(0)

  // WebSocket subscription
  const wsStore = useWebSocketStore()
  let conversationsSubscriptionId: SubscriptionId | null = null
  let stopReconnectionWatcher: WatchStopHandle | null = null

  const syncStatus = computed<SyncStatus>(() => {
    const globalState = wsStore.connectionState
    if (globalState === 'connected') { return 'connected' }
    if (globalState === 'connecting' || globalState === 'reconnecting') { return 'connecting' }
    if (globalState === 'error') { return 'error' }
    return 'disconnected'
  })

  // Filters and Pagination
  const filters = ref<ConversationFilters>({
    status: undefined,
    platform: undefined,
    teamId: undefined
  })

  // Active filters set by controller - used by all fetch paths (polling, refresh, silent refresh)
  const activeFilters = ref<ConversationFilters>({})
  const pagination = ref({
    page: 1,
    pageSize: LIST_PAGE_SIZE,
    total: 0,
    totalPages: 0
  })

  // Stats
  const stats = ref({
    total: 0,
    active: 0,
    assigned: 0,
    pending: 0,
    unreadCount: 0
  })

  // ═══════════════════════════════════════════════════════════════════
  // Computed
  // ═══════════════════════════════════════════════════════════════════
  const allMessages = computed(() => {
    const allMsgs = [...messages.value, ...optimisticMessages.value]
    return allMsgs.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
  })

  const unreadConversations = computed(() =>
    conversations.value.filter(c => c.unreadCount && c.unreadCount > 0)
  )

  const isLoading = computed(() => loading.value || refreshing.value || updating.value)
  const showSkeleton = computed(() => loading.value && conversations.value.length === 0)
  const showShimmer = computed(() => (refreshing.value || updating.value) && conversations.value.length > 0)
  const canLoadMore = computed(() =>
    pagination.value.page < pagination.value.totalPages && !loadingMore.value
  )

  // ═══════════════════════════════════════════════════════════════════
  // Utility functions (kept in main store - used by many sub-modules)
  // ═══════════════════════════════════════════════════════════════════
  const clearError = () => {
    error.value = null
  }

  const clearTransferredState = () => {
    transferredConversation.value = null
  }

  const clearReceivedState = () => {
    receivedConversation.value = null
  }

  const handleError = (err: unknown, defaultMessage: string) => {
    console.error(err)
    error.value = translateError(err, defaultMessage)
    setTimeout(clearError, 5000)
  }

  // Smart merge function to update only changed conversations
  const updateConversationsIncrementally = (newConversations: Conversation[], logChanges = false) => {
    const startTime = performance.now()
    const existingMap = new Map(conversations.value.map(c => [c.id, c]))

    let changedCount = 0
    let addedCount = 0

    const updatedList = newConversations.map(newConv => {
      const existing = existingMap.get(newConv.id)

      if (!existing) {
        addedCount++
        return newConv
      } else if (!hasConversationChanged(existing, newConv)) {
        return existing
      } else {
        changedCount++
        return newConv
      }
    })

    const removedCount = conversations.value.length - newConversations.length
    conversations.value = updatedList
    lastUpdateTime.value = new Date()
    updateCount.value++

    if (logChanges) {
      const duration = performance.now() - startTime
      frontendLogger.debug(`[ConversationsStore] Incremental update completed:`, {
        total: updatedList.length,
        changed: changedCount,
        added: addedCount,
        removed: removedCount,
        duration: `${duration.toFixed(2)}ms`,
        updateCount: updateCount.value
      })
    }
  }

  const listWindow = createListWindow({
    conversations,
    pagination,
    replaceRows: updateConversationsIncrementally,
    getUserId: () => useAuthStore().currentAgent?.id
  })

  // Legacy method for backward compatibility
  const updateConversationInList = (updatedConversation: Conversation) => {
    const index = conversations.value.findIndex(c => c.id === updatedConversation.id)
    if (index !== -1) {
      conversations.value.splice(index, 1, updatedConversation)
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  // Real-Time Direct Update Methods (Phase B4)
  // ═══════════════════════════════════════════════════════════════════

  const moveConversationToTop = (conversationId: string) => {
    const index = conversations.value.findIndex(c => c.id === conversationId)
    if (index > 0) {
      const removed = conversations.value.splice(index, 1)
      if (removed.length > 0 && removed[0]) {
        conversations.value.unshift(removed[0])
        frontendLogger.debug(`[ConversationsStore] Moved conversation ${conversationId} to top`)
      }
    }
  }

  const updateStatsFromConversations = () => {
    stats.value = computeStatsFromConversations(conversations.value)
  }

  // Bumped by every local unread write, so an in-flight refreshUnreadCount can tell its response is stale
  const unreadGenerations = new Map<string, number>()
  const bumpUnreadGeneration = (conversationId: string): number => {
    const next = (unreadGenerations.get(conversationId) ?? 0) + 1
    unreadGenerations.set(conversationId, next)
    return next
  }
  const getUnreadGeneration = (conversationId: string): number => unreadGenerations.get(conversationId) ?? 0

  // Customer messages counted over the socket: what a mark read / unread request must not erase
  const unreadArrivals = new Map<string, number>()
  const getUnreadArrivals = (conversationId: string): number => unreadArrivals.get(conversationId) ?? 0

  const updateConversationFromWebSocketMessage = (
    conversationId: string,
    messageData: {
      content?: string
      messageType?: string
      timestamp?: string | number
      sender?: { id?: string; name?: string; role?: string }
      senderType?: 'customer' | 'agent'
      senderId?: string
      platform?: string
      awaitingSince?: string | null
    },
    options: { incrementUnread?: boolean; moveToTop?: boolean } = {}
  ) => {
    const { incrementUnread = true, moveToTop = true } = options
    const index = conversations.value.findIndex(c => c.id === conversationId)

    if (index === -1) {
      frontendLogger.debug(`[ConversationsStore] Conversation ${conversationId} not found in list, will fetch via polling`)
      pollConversations()
      return false
    }

    const conversation = conversations.value[index]
    if (!conversation) {
      frontendLogger.debug(`[ConversationsStore] Conversation object is undefined at index ${index}`)
      pollConversations()
      return false
    }

    const nowTimestamp = messageData.timestamp
      ? (typeof messageData.timestamp === 'number'
          ? messageData.timestamp
          : new Date(messageData.timestamp).getTime())
      : Date.now()

    const incremented = incrementUnread && messageData.senderType === 'customer'
    if (incremented) {
      bumpUnreadGeneration(conversationId)
      unreadArrivals.set(conversationId, getUnreadArrivals(conversationId) + 1)
    }

    const updatedConversation: Conversation = {
      ...conversation,
      lastMessageAt: nowTimestamp,
      updatedAt: nowTimestamp,
      // first_response_at is the first HUMAN reply; auto-replies do not count
      firstResponseAt: messageData.senderType === 'agent' && messageData.senderId !== AUTO_REPLY_SENDER_ID
        ? (conversation.firstResponseAt || nowTimestamp)
        : conversation.firstResponseAt,
      lastMessage: messageData.content ? {
        id: crypto.randomUUID(),
        conversationId,
        content: messageData.content,
        messageType: (messageData.messageType || 'text') as Message['messageType'],
        senderType: (messageData.senderType || (messageData.sender?.role === 'customer' ? 'customer' : 'agent')) as Message['senderType'],
        senderId: messageData.sender?.id || '',
        platform: (messageData.platform || conversation.platform || 'line') as Message['platform'],
        timestamp: nowTimestamp,
        createdAt: nowTimestamp,
        updatedAt: nowTimestamp,
        deliveryStatus: 'delivered'
      } : conversation.lastMessage,
      // The backend reads the trigger-maintained marker into the event; without it keep ours
      // until the next sync rather than guessing (recall window, first-contact sign-off).
      awaitingSince: messageData.awaitingSince !== undefined ? messageData.awaitingSince : conversation.awaitingSince,
      unreadCount: incremented
        ? (conversation.unreadCount || 0) + 1
        : conversation.unreadCount || 0
    }

    conversations.value.splice(index, 1, updatedConversation)
    conversationCache.setConversation(updatedConversation)

    if (moveToTop) {
      moveConversationToTop(conversationId)
    }

    updateStatsFromConversations()

    frontendLogger.debug(`[ConversationsStore] Real-time update applied to conversation ${conversationId}`, {
      lastMessage: messageData.content?.substring(0, 30),
      unreadCount: updatedConversation.unreadCount,
      movedToTop: moveToTop,
      firstResponseAt: updatedConversation.firstResponseAt,
      senderType: messageData.senderType
    })

    return true
  }

  const updateConversationStatus = (
    conversationId: string,
    updates: Partial<Pick<Conversation, 'status' | 'assignedTeamId' | 'unreadCount' | 'assignedTeam' | 'awaitingSince' | 'unreadFloorAt'>>
  ) => {
    let listUpdated = false
    let currentUpdated = false

    // refreshUnreadCount's own write lands here too; harmless, it has already checked its generation
    if ('unreadCount' in updates) { bumpUnreadGeneration(conversationId) }

    const index = conversations.value.findIndex(c => c.id === conversationId)

    if (index !== -1) {
      const conversation = conversations.value[index]
      if (conversation) {
        const updatedConversation: Conversation = {
          ...conversation,
          ...updates,
          updatedAt: Date.now()
        }

        conversations.value.splice(index, 1, updatedConversation)
        conversationCache.setConversation(updatedConversation)
        updateStatsFromConversations()
        listUpdated = true

        if (currentConversation.value && currentConversation.value.id === conversationId) {
          currentConversation.value = updatedConversation
          currentUpdated = true
        }

        frontendLogger.debug(`[ConversationsStore] Status update applied to conversation ${conversationId}`, {
          updates,
          listUpdated,
          currentUpdated
        })
      }
    }

    // FIX: Update currentConversation even if not in list
    if (!currentUpdated && currentConversation.value && currentConversation.value.id === conversationId) {
      frontendLogger.debug(`[ConversationsStore] Conversation not in list, but updating currentConversation:`, {
        conversationId,
        updates
      })

      currentConversation.value = {
        ...currentConversation.value,
        ...updates,
        updatedAt: Date.now()
      }
      currentUpdated = true

      frontendLogger.debug(`[ConversationsStore] Updated currentConversation (not in list) for ${conversationId}`)
    }

    if (!listUpdated && !currentUpdated) {
      frontendLogger.debug(`[ConversationsStore] Conversation ${conversationId} not found in list or currentConversation`)
    }

    return listUpdated || currentUpdated
  }

  // ═══════════════════════════════════════════════════════════════════
  // Sub-module: Realtime handler
  // ═══════════════════════════════════════════════════════════════════
  const { handleRealtimeUpdate, pollConversations, refreshUnreadCount } = createRealtimeHandler({
    conversations,
    currentConversation,
    transferredConversation,
    receivedConversation,
    lastUpdateTime,
    activeFilters,
    error,
    loadError,
    updateConversationFromWebSocketMessage,
    updateConversationStatus,
    listWindow,
    updateStatsFromConversations,
    bumpUnreadGeneration,
    getUnreadGeneration
  })

  // ═══════════════════════════════════════════════════════════════════
  // Sub-module: Assignment actions
  // ═══════════════════════════════════════════════════════════════════
  const {
    isAssignmentPending,
    assignConversation,
    assignConversationToTeam,
    unassignConversation,
    transferConversationToTeam
  } = createAssignmentActions({
    conversations,
    currentConversation,
    error,
    handleError
  })

  // Latest-wins for every list request: a response from a superseded one (e.g. the previous
  // scope tab) must not overwrite the list. The new request owns the flags, so clear the old ones.
  let fetchSeq = 0
  const beginListFetch = () => {
    const seq = ++fetchSeq
    loading.value = false
    refreshing.value = false
    updating.value = false
    loadingMore.value = false
    return () => seq === fetchSeq
  }

  // ═══════════════════════════════════════════════════════════════════
  // Sub-module: Cache strategy
  // ═══════════════════════════════════════════════════════════════════
  const {
    optimisticUpdateConversation,
    loadWithCache,
    preloadNextPage,
    preloadAdjacentConversationMessages
  } = createCacheStrategy({
    conversations,
    loading,
    updating,
    error,
    loadError,
    filters,
    pagination,
    handleError,
    listWindow,
    beginListFetch,
    getCurrentUserId: () => useAuthStore().currentAgent?.id
  })

  // ═══════════════════════════════════════════════════════════════════
  // Sub-module: Background sync
  // ═══════════════════════════════════════════════════════════════════
  const {
    startBackgroundSync,
    stopBackgroundSync,
    handleVisibilityChange,
    triggerReconnectionSync,
    startPendingCleanup,
    stopPendingCleanup
  } = createBackgroundSync({
    conversations,
    pollConversations,
    updateStatsFromConversations
  })

  // ═══════════════════════════════════════════════════════════════════
  // Fetch methods
  // ═══════════════════════════════════════════════════════════════════

  const fetchConversations = async (newFilters?: ConversationFilters, page = 1, append = false) => {
    if (newFilters) {
      filters.value = { ...newFilters }
      activeFilters.value = { ...newFilters }
    }
    const isLatest = beginListFetch()
    const requested = filters.value
    // A refresh re-reads the loaded rows in one request, so appended pages survive it
    const pageSize = append ? LIST_PAGE_SIZE : listWindow.requestSize(requested)

    if (append) { loadingMore.value = true } else { loading.value = true }
    error.value = null
    loadError.value = null

    try {
      const response = await conversationApi.list({
        page,
        pageSize,
        ...buildListParams(requested)
      })

      if (!isLatest()) { return }

      if (response.success && response.data) {
        const data = response.data as Conversation[] | PaginatedResponse<Conversation>
        const conversationList = Array.isArray(data) ? data : data.items || []
        const total = Array.isArray(data) ? data.length : data.total

        if (append) {
          listWindow.addPage(requested, conversationList, total)
        } else {
          listWindow.setHead(requested, conversationList, total)
        }
      } else {
        handleError(response.error, '獲取對話列表失敗')
        loadError.value = error.value ?? '載入對話失敗'
      }
    } catch (err) {
      if (!isLatest()) { return }
      handleError(err, '網路錯誤，無法載入對話列表')
      // Always recorded: the view decides by what it can actually display (rows of another scope may linger).
      loadError.value = error.value ?? '載入對話失敗'
    } finally {
      if (isLatest()) {
        loading.value = false
        refreshing.value = false
        updating.value = false
        loadingMore.value = false
      }
    }
  }

  const refreshConversations = async () => {
    frontendLogger.debug('[ConversationsStore] User refresh triggered, activeFilters:', activeFilters.value)
    await fetchConversations(activeFilters.value, 1, false)
  }

  const silentRefresh = async () => {
    frontendLogger.debug('[ConversationsStore] Silent background refresh, activeFilters:', activeFilters.value)
    await fetchConversations(activeFilters.value, 1, false)
  }

  const setActiveFilters = (newFilters: ConversationFilters) => {
    activeFilters.value = { ...newFilters }
    frontendLogger.debug('[ConversationsStore] Active filters updated:', activeFilters.value)
  }

  // Latest-wins for the detail: a late response must not put another customer on screen
  let detailSeq = 0

  const fetchConversation = async (id: string) => {
    if (!id) { return }
    const seq = ++detailSeq

    const existing = conversations.value.find(c => c.id === id)
    if (existing) {
      currentConversation.value = existing
    } else if (currentConversation.value?.id !== id) {
      currentConversation.value = null
    }

    loading.value = true
    error.value = null

    try {
      const response = await conversationApi.getConversation(id)
      if (response.success && response.data) {
        updateConversationInList(response.data)
        if (seq === detailSeq) { currentConversation.value = response.data }
      } else if (seq === detailSeq) {
        handleError(response.error, '無法載入對話詳情')
      }
    } catch (err) {
      if (seq === detailSeq) { handleError(err, '網路錯誤，無法載入對話') }
    } finally {
      loading.value = false
    }
  }

  const fetchMessages = async (conversationId: string, append = false) => {
    if (!conversationId) { return }

    messagesLoading.value = true
    error.value = null

    try {
      const response = await messageApi.list(conversationId)
      if (response.success && response.data) {
        if (append) {
          messages.value = [...messages.value, ...response.data]
        } else {
          messages.value = response.data
        }
        optimisticMessages.value = []
      } else {
        handleError(response.error, '無法載入訊息')
      }
    } catch (err) {
      handleError(err, '網路錯誤，無法載入訊息')
    } finally {
      messagesLoading.value = false
    }
  }

  const sendMessage = async (conversationId: string, content: string, platform?: Platform) => {
    if (!conversationId) {
      error.value = '沒有選擇對話'
      return false
    }

    if (!content || !content.trim()) {
      return false
    }

    const authStore = useAuthStore()
    if (!authStore.currentAgent) { return false }

    const optimisticMessage: Message = {
      id: `temp-${Date.now()}`,
      conversationId,
      senderId: authStore.currentAgent.id,
      senderType: 'agent',
      content: content.trim(),
      timestamp: new Date(),
      createdAt: new Date(),
      platform: platform || 'line',
      messageType: 'text'
    }

    optimisticMessages.value.push(optimisticMessage)
    sendingMessage.value = true
    error.value = null

    try {
      const response = await messageApi.send(conversationId, {
        content: content.trim(),
        platform: platform || 'line',
        messageType: 'text'
      })

      if (response.success && response.data) {
        optimisticMessages.value = optimisticMessages.value.filter(m => m.id !== optimisticMessage.id)
        messages.value.push(response.data)

        if (currentConversation.value && currentConversation.value.id === conversationId) {
          currentConversation.value.lastMessage = response.data
          updateConversationInList(currentConversation.value)
        }

        return true
      } else {
        optimisticMessages.value = optimisticMessages.value.filter(m => m.id !== optimisticMessage.id)
        handleError(response.error, '訊息發送失敗')
        return false
      }
    } catch (err) {
      optimisticMessages.value = optimisticMessages.value.filter(m => m.id !== optimisticMessage.id)
      handleError(err, '網路錯誤，訊息發送失敗')
      return false
    } finally {
      sendingMessage.value = false
    }
  }

  // Latest mark read / unread per conversation wins: an older response must not undo a newer click
  const unreadMarks = new Map<string, symbol>()

  const findConversation = (conversationId: string) =>
    conversations.value.find(c => c.id === conversationId)
      ?? (currentConversation.value?.id === conversationId ? currentConversation.value : undefined)

  const writeUnread = (conversationId: string, unreadCount: number) => {
    bumpUnreadGeneration(conversationId)
    const index = conversations.value.findIndex(c => c.id === conversationId)
    const row = conversations.value[index]
    if (row) { conversations.value[index] = { ...row, unreadCount } }
    if (currentConversation.value?.id === conversationId) {
      currentConversation.value.unreadCount = unreadCount
    }
  }

  // Shows the guess at once and returns how to settle it against what happened meanwhile
  const startUnreadMark = (conversationId: string, guess: (_previous: number) => number) => {
    const mark = Symbol()
    unreadMarks.set(conversationId, mark)
    const target = findConversation(conversationId)
    const previous = target?.unreadCount ?? 0
    const optimistic = guess(previous)
    const arrivalsBefore = getUnreadArrivals(conversationId)
    const arrived = () => getUnreadArrivals(conversationId) - arrivalsBefore
    if (target) { writeUnread(conversationId, optimistic) }

    return {
      arrived,
      isLatest: () => unreadMarks.get(conversationId) === mark,
      rollback: () => {
        const current = findConversation(conversationId)
        if (unreadMarks.get(conversationId) !== mark || !target || !current) { return }
        // Closed meanwhile (reads 0 for everyone), or a server count already replaced the guess
        if (current.status === 'closed' || current.unreadCount !== optimistic + arrived()) { return }
        writeUnread(conversationId, previous + arrived())
      }
    }
  }

  const markAsRead = async (conversationId: string) => {
    if (!conversationId) { return false }

    const mark = startUnreadMark(conversationId, () => 0)
    try {
      const response = await conversationApi.markAsRead(conversationId)
      if (response.success) {
        // Again: a list read sent before the server saved this may have brought the old count back
        if (mark.isLatest()) { writeUnread(conversationId, mark.arrived()) }
        return true
      }
      mark.rollback()
      handleError(response.error, '標記已讀失敗')
      return false
    } catch (err) {
      mark.rollback()
      handleError(err, '網路錯誤，標記已讀失敗')
      return false
    }
  }

  // 標記為未讀：後端設定手動未讀標記並回傳重算後的未讀數
  // （即使客服已回覆最後一則訊息，後端也會將未讀數下限設為 1）
  const markAsUnread = async (conversationId: string) => {
    if (!conversationId) { return false }

    const mark = startUnreadMark(conversationId, previous => Math.max(previous, 1))
    try {
      const response = await conversationApi.markAsUnread(conversationId)
      if (response.success) {
        if (mark.isLatest()) {
          // 後端保證回傳值 >= 1（手動未讀下限）；防禦性地在前端也套用同樣下限
          const server = Math.max(response.data?.unreadCount ?? 1, 1)
          const local = mark.arrived() > 0 ? findConversation(conversationId)?.unreadCount ?? 0 : 0
          writeUnread(conversationId, Math.max(server, local))
        }
        return true
      }
      mark.rollback()
      handleError(response.error, '標記未讀失敗')
      return false
    } catch (err) {
      mark.rollback()
      handleError(err, '網路錯誤，標記未讀失敗')
      return false
    }
  }

  // 回滾結案時的未讀數。樂觀結案把本地未讀歸 0，之後 WebSocket 只會對它 +1（客戶新訊息，
  // 見 updateConversationFromWebSocketMessage；對既有對話沒有「絕對值」覆寫路徑，只有結案時歸 0），
  // 所以請求期間 current 內的值就是「歸 0 之後新增的 delta」，需與結案前的積壓相加，
  // 否則 5 -> 0 -> +1 -> 回滾會得到 1 而不是 6。重新開啟不動未讀數，原值照舊。
  const rollbackUnread = (closed: boolean, saved: number, currentUnread: number | undefined): number =>
    closed ? saved + Math.max(currentUnread ?? 0, 0) : saved

  // 結案 / 重新開啟（optimistic UI：先改本地狀態，失敗則回滾）
  const setConversationClosed = async (conversationId: string, closed: boolean): Promise<boolean> => {
    if (!conversationId) { return false }

    const target = conversations.value.find(c => c.id === conversationId)
      ?? (currentConversation.value?.id === conversationId ? currentConversation.value : undefined)
    const previousStatus = target?.status
    const previousUnread = target?.unreadCount ?? 0
    const optimisticStatus: Conversation['status'] = closed
      ? 'closed'
      : (target?.assignedTeamId ? 'assigned' : 'active')

    // 已結案的對話對所有客服都算 0 未讀（後端同規則）
    if (previousStatus) {
      updateConversationStatus(conversationId, closed ? { status: optimisticStatus, unreadCount: 0 } : { status: optimisticStatus })
    }

    const rollback = () => {
      if (!previousStatus) { return }
      const current = conversations.value.find(c => c.id === conversationId)
        ?? (currentConversation.value?.id === conversationId ? currentConversation.value : undefined)
      // 請求期間 WebSocket 已推進狀態（例如客戶新訊息自動重新開啟）→ 以較新的狀態為準，不回滾
      if (current && current.status !== optimisticStatus) { return }
      const unreadCount = rollbackUnread(closed, previousUnread, current?.unreadCount)
      updateConversationStatus(conversationId, { status: previousStatus, unreadCount })
    }

    try {
      const response = closed
        ? await conversationApi.closeConversation(conversationId)
        : await conversationApi.reopenConversation(conversationId)

      if (response.success) {
        if (response.data?.status) {
          // The wait marker and the floor come back with the status: a close clears the marker and moves the
          // floor, a prompt reopen restores both
          const { awaitingSince, unreadFloorAt } = response.data
          updateConversationStatus(conversationId, {
            status: response.data.status,
            ...(awaitingSince !== undefined ? { awaitingSince } : {}),
            ...(unreadFloorAt !== undefined ? { unreadFloorAt } : {})
          })
          // The restored floor makes this agent's unread messages count again; the close had zeroed the badge
          if (!closed && response.data.status !== 'closed') { void refreshUnreadCount(conversationId) }
        }
        return true
      }
      rollback()
      handleError(response.error, closed ? '結案失敗' : '重新開啟失敗')
      return false
    } catch (err) {
      rollback()
      handleError(err, closed ? '網路錯誤，結案失敗' : '網路錯誤，重新開啟失敗')
      return false
    }
  }

  // 批量結案 / 重新開啟（optimistic UI）：只送出需要變更的 id，失敗則全部回滾。
  // 回傳實際變更筆數；失敗回傳 null。
  const bulkSetConversationsClosed = async (ids: string[], closed: boolean): Promise<number | null> => {
    const previous = new Map<string, Pick<Conversation, 'status' | 'unreadCount'>>()
    for (const id of ids) {
      const target = conversations.value.find(c => c.id === id)
      if (!target || previous.has(id)) { continue }
      const needsChange = closed ? target.status !== 'closed' : target.status === 'closed'
      if (needsChange) { previous.set(id, { status: target.status, unreadCount: target.unreadCount }) }
    }

    const changedIds = Array.from(previous.keys())
    if (changedIds.length === 0) { return 0 }

    const optimisticStatuses = new Map<string, Conversation['status']>()
    for (const id of changedIds) {
      const target = conversations.value.find(c => c.id === id)
      const optimisticStatus: Conversation['status'] = closed
        ? 'closed'
        : (target?.assignedTeamId ? 'assigned' : 'active')
      optimisticStatuses.set(id, optimisticStatus)
      // 已結案的對話對所有客服都算 0 未讀（後端同規則）
      updateConversationStatus(id, closed ? { status: optimisticStatus, unreadCount: 0 } : { status: optimisticStatus })
    }

    const rollback = () => {
      for (const [id, state] of previous) {
        const current = conversations.value.find(c => c.id === id)
        // 請求期間狀態已被即時事件或其他操作改走 → 保留較新的狀態；未讀數同理
        if (current && current.status !== optimisticStatuses.get(id)) { continue }
        const unreadCount = rollbackUnread(closed, state.unreadCount, current?.unreadCount)
        updateConversationStatus(id, { status: state.status, unreadCount })
      }
    }

    try {
      const response = closed
        ? await conversationApi.bulkClose(changedIds)
        : await conversationApi.bulkReopen(changedIds)

      if (response.success) {
        const statuses = response.data?.statuses
        if (statuses) {
          for (const [id, status] of Object.entries(statuses)) {
            if (previous.has(id)) {
              updateConversationStatus(id, { status: status as Conversation['status'] })
            }
          }
          // 伺服器略過的 id（本地資料過期、或剛被別的請求改走）不在 statuses 裡：
          // 樂觀狀態是我們猜的，只針對這些 id 向伺服器取得實際狀態並合併進列表
          // （不重抓整頁：那會把已載入的後續頁面換成第一頁）
          // ponytail: 一個 id 一次請求；略過的通常只有少數幾筆，數量大時再改成批次端點
          const skipped = changedIds.filter(id => !(id in statuses))
          if (skipped.length > 0) {
            void Promise.allSettled(skipped.map(async id => {
              const fresh = await conversationApi.getConversation(id)
              // 回應抵達前列表狀態已被即時事件或其他操作改走 → 這份讀取較舊，不覆蓋
              if (conversations.value.find(c => c.id === id)?.status !== optimisticStatuses.get(id)) { return }
              if (fresh.success && fresh.data?.status) {
                updateConversationStatus(id, { status: fresh.data.status })
              }
            }))
          }
        }
        return response.data?.affectedCount ?? changedIds.length
      }
      rollback()
      handleError(response.error, closed ? '批量結案失敗' : '批量重新開啟失敗')
      return null
    } catch (err) {
      rollback()
      handleError(err, closed ? '網路錯誤，批量結案失敗' : '網路錯誤，批量重新開啟失敗')
      return null
    }
  }

  const loadMore = async () => {
    if (loadingMore.value) { return }
    // activeFilters, not filters: the first load goes through loadWithCache, which only sets the former
    const nextPage = listWindow.nextPage(activeFilters.value)
    if (nextPage === null) { return }
    await fetchConversations(activeFilters.value, nextPage, true)
  }

  const refresh = async () => {
    await fetchConversations(filters.value)
  }

  const clearMessages = () => {
    messages.value = []
    optimisticMessages.value = []
  }

  const setConversations = (newConversations: Conversation[]) => {
    conversations.value = newConversations
  }

  // Test compatibility aliases
  const loadConversations = fetchConversations
  const loadMessages = fetchMessages
  const loadStats = async () => {
    try {
      const response = await conversationApi.getStats?.()
      if (response?.success && response.data) {
        stats.value = response.data
      } else {
        stats.value = computeStatsFromConversations(conversations.value)
      }
    } catch (err) {
      stats.value = computeStatsFromConversations(conversations.value)
      handleError(err, '統計資料載入失敗')
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  // Realtime initialization & cleanup
  // ═══════════════════════════════════════════════════════════════════

  const initializeRealtime = async () => {
    if (conversationsSubscriptionId) {
      frontendLogger.debug(`[ConversationsStore] Already subscribed to conversations (ID: ${conversationsSubscriptionId.substring(0, 8)}), skipping`)
      return
    }

    frontendLogger.debug('[ConversationsStore] Initializing real-time sync (Phase B3)...')

    updating.value = true

    if (!wsStore.isConnected) {
      frontendLogger.debug('[ConversationsStore] Connecting to global WebSocket...')
      await wsStore.connect()
    }

    conversationsSubscriptionId = wsStore.subscribe('conversations', (message) => {
      frontendLogger.debug('[ConversationsStore] Received message on conversations channel:', {
        type: message.type,
        conversationId: message.conversationId,
        action: (message.data as Record<string, unknown>)?.action
      })
      handleRealtimeUpdate(message)
    })

    if (!stopReconnectionWatcher) {
      stopReconnectionWatcher = watch(
        () => wsStore.connectionState,
        async (newState, oldState) => {
          if (oldState === 'reconnecting' && newState === 'connected') {
            frontendLogger.debug('[ConversationsStore] WebSocket reconnected; triggering reconciliation sync')
            await triggerReconnectionSync()
          }
        }
      )
      frontendLogger.debug('[ConversationsStore] Added WebSocket reconnection watcher')
    }

    // Start LIFF pending cleanup timer
    startPendingCleanup()

    // Start background sync
    startBackgroundSync()

    // Listen for page visibility changes
    document.addEventListener('visibilitychange', handleVisibilityChange)
    frontendLogger.debug('[ConversationsStore] Added visibility change listener')

    updating.value = false

    frontendLogger.debug(`[ConversationsStore] Subscribed to conversations (ID: ${conversationsSubscriptionId?.substring(0, 8)})`)
  }

  const cleanup = () => {
    frontendLogger.debug('[ConversationsStore] Cleaning up real-time sync...')

    if (conversationsSubscriptionId) {
      wsStore.unsubscribe(conversationsSubscriptionId)
      conversationsSubscriptionId = null
      frontendLogger.debug('[ConversationsStore] Unsubscribed from conversations')
    }

    if (stopReconnectionWatcher) {
      stopReconnectionWatcher()
      stopReconnectionWatcher = null
      frontendLogger.debug('[ConversationsStore] Removed WebSocket reconnection watcher')
    }

    stopPendingCleanup()
    stopBackgroundSync()

    document.removeEventListener('visibilitychange', handleVisibilityChange)
    frontendLogger.debug('[ConversationsStore] Removed visibility change listener')

    error.value = null
    updating.value = false
  }

  // ═══════════════════════════════════════════════════════════════════
  // Public API (identical to original - 76 exports)
  // ═══════════════════════════════════════════════════════════════════
  return {
    // State
    conversations,
    currentConversation,
    messages,
    loading,
    loadingMore,
    error,
    loadError,
    messagesLoading,
    sendingMessage,
    optimisticMessages,
    filters,
    pagination,
    stats,
    syncStatus,
    transferredConversation,
    receivedConversation,

    // Computed
    allMessages,
    unreadConversations,
    isLoading,
    showSkeleton,
    showShimmer,
    canLoadMore,

    // Actions
    fetchConversations,
    fetchConversation,
    fetchMessages,
    sendMessage,
    isAssignmentPending,
    assignConversation,
    assignConversationToTeam,
    transferConversationToTeam,
    unassignConversation,
    markAsRead,
    markAsUnread,
    setConversationClosed,
    bulkSetConversationsClosed,
    loadMore,
    loadMoreConversations: loadMore,
    refresh,
    refreshConversations,
    silentRefresh,
    setActiveFilters,
    activeFilters,
    clearMessages,
    setConversations,
    clearError,
    clearTransferredState,
    clearReceivedState,

    // Optimistic updates and cache strategies
    optimisticUpdateConversation,
    loadWithCache,
    preloadNextPage,
    preloadAdjacentConversationMessages,

    // Test compatibility methods
    loadConversations,
    loadMessages,
    loadStats,

    // Utilities
    updateConversationInList,
    applyCustomerUpdate: (payload: CustomerUpdatedPayload) => {
      const n = applyCustomerUpdate(conversations.value, currentConversation.value, payload)
      conversationCache.invalidateAll()
      return n
    },

    // Real-time sync (Phase B1)
    initializeRealtime,
    cleanup,

    // Background Sync
    triggerReconnectionSync,

    // Real-time direct updates (Phase B4)
    updateConversationFromWebSocketMessage,
    updateConversationStatus,
    moveConversationToTop,
    updateStatsFromConversations
  }
})
