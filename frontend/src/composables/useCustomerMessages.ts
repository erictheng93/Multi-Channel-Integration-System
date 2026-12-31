// Customer Messages Composable - 連接到新的 Customer Conversation System
// 提供與 useMessages 相同的接口，但使用 /api/customer-conversations/* 端點
import { ref, computed, getCurrentScope, onScopeDispose } from 'vue'
import type { Message } from '@/types'
import { conversationCache } from '@/utils/conversationCache'
import { getApiUrl } from '@/config/runtime'
import { createLogger } from '@/utils/logger'
import { authenticatedFetch, buildAuthenticatedHeaders } from '@/api/authenticatedFetch'
import { correlationIdOf, releaseBlobUrls } from '@/composables/conversation/messageMetadata'
import { isUnsent } from '@/composables/conversation/unsentMessages'

const frontendLogger = createLogger('useCustomerMessages')

export interface CustomerMessagesOptions {
  enablePagination?: boolean
  pageSize?: number
  enableProgressiveLoading?: boolean //  啟用漸進式加載
}

export function useCustomerMessages(conversationId: string, options?: CustomerMessagesOptions) {
  // 配置
  const pageSize = options?.pageSize ?? 30
  // FIX: Disabled progressive loading by default to prevent flicker/shaking
  // Progressive loading causes two-phase render which leads to layout shifts
  // Set to true only if you want faster initial display at the cost of visual stability
  const enableProgressiveLoading = options?.enableProgressiveLoading ?? false
  // enablePagination 保留供未來使用
  // const enablePagination = options?.enablePagination ?? false

  // 狀態
  const messages = ref<Message[]>([])
  const loading = ref(false)
  const hasMore = ref(true)
  const loadingHistory = ref(false)
  const isLoadingInitial = ref(false) //  初始加載狀態
  const initialLoadComplete = ref(false) //  初始加載是否完成
  // True until a first fetch succeeds after one has failed: the history on screen is not the history
  const loadFailed = ref(false)
  let loadedFromServer = false
  const isHistoryPrepending = ref(false) //  FIX: 標記歷史消息正在前插（用於滾動位置保持）
  const historyPrependCount = ref(0) //  FIX: 前插的歷史消息數量

  // ═══════════════════════════════════════════════════════════════════════════
  // FIX: 使用統一的 getApiUrl (from @/config/runtime)
  // 開發環境使用相對路徑 (通過 Vite Proxy)，生產環境使用絕對路徑
  // ═══════════════════════════════════════════════════════════════════════════

  // 獲取認證 token -  FIX: 同時支援兩種認證方式
  const getAuthHeaders = (
    method = 'GET',
    headers?: ConstructorParameters<typeof globalThis.Headers>[0]
  ) => {
    const nextHeaders = buildAuthenticatedHeaders(method, headers)
    nextHeaders.set('X-Conversation-Id', conversationId)
    return nextHeaders
  }

  /**
   * 漸進式加載：先加載最近消息，然後加載歷史
   */
  const fetchMessages = async (): Promise<boolean> => {
    if (enableProgressiveLoading) {
      await fetchProgressively()
      return true
    }
    return fetchAllMessages()
  }

  /**
   * 漸進式加載實現
   */
  const fetchProgressively = async () => {
    loading.value = true
    isLoadingInitial.value = true

    try {
      // ========== 階段 1: 快速加載最近 10 條消息 ==========
      frontendLogger.debug('[Progressive] Phase 1: Loading recent messages...')
      const initialLimit = 10

      const initialResponse = await authenticatedFetch(
        getApiUrl(`/api/customer-conversations/${conversationId}/messages?limit=${initialLimit}`),
        {
          headers: getAuthHeaders()
        }
      )

      const initialData = await initialResponse.json()

      if (initialData.success && initialData.messages) {
        // 快速顯示最近的消息
        messages.value = initialData.messages.sort((a: Message, b: Message) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        )

        hasMore.value = initialData.hasMore || false
        initialLoadComplete.value = true

        frontendLogger.debug(`[Progressive] Phase 1 complete: ${messages.value.length} recent messages`)

        // 更新緩存
        const lastMessage = messages.value[messages.value.length - 1]
        const lastTime = lastMessage?.createdAt
        conversationCache.set(conversationId, {
          messageCount: messages.value.length,
          lastMessageTime: typeof lastTime === 'string' ? lastTime : new Date(lastTime || Date.now()).toISOString()
        })
      }

      isLoadingInitial.value = false
      loading.value = false

      // ========== 階段 2: 背景加載更多歷史消息 ==========
      if (initialData.hasMore && pageSize > initialLimit) {
        setTimeout(async () => {
          await loadMoreHistoryInBackground()
        }, 300) // 300ms 後開始背景加載
      }
    } catch (error) {
      console.error('[Progressive] Error in progressive loading:', error)
      isLoadingInitial.value = false
      loading.value = false
    }
  }

  /**
   * 背景加載歷史消息
   */
  const loadMoreHistoryInBackground = async () => {
    if (!messages.value.length || loadingHistory.value) {
      return
    }

    loadingHistory.value = true
    frontendLogger.debug('[Progressive] Phase 2: Loading history in background...')

    try {
      const oldestMessage = messages.value[0]

      if (!oldestMessage) {
        loadingHistory.value = false
        return
      }

      const remainingLimit = pageSize - messages.value.length

      if (remainingLimit <= 0) {
        loadingHistory.value = false
        return
      }

      const response = await authenticatedFetch(
        getApiUrl(`/api/customer-conversations/${conversationId}/messages?before=${oldestMessage.id}&limit=${remainingLimit}`),
        {
          headers: getAuthHeaders()
        }
      )

      const data = await response.json()

      if (data.success && data.messages && data.messages.length > 0) {
        const olderMessages = data.messages.sort((a: Message, b: Message) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        )

        // FIX: 標記歷史前插開始，讓 VirtualMessageList 可以保持滾動位置
        isHistoryPrepending.value = true
        historyPrependCount.value = olderMessages.length
        frontendLogger.debug(`[Progressive] Setting isHistoryPrepending=true, count=${olderMessages.length}`)

        messages.value = [...olderMessages, ...messages.value]
        hasMore.value = data.hasMore || false

        frontendLogger.debug(`[Progressive] Phase 2 complete: ${olderMessages.length} history messages loaded`)

        // 更新緩存
        conversationCache.set(conversationId, {
          messageCount: messages.value.length
        })

        // FIX: 在下一個 tick 重置標記（讓 VirtualMessageList 有時間處理）
        setTimeout(() => {
          isHistoryPrepending.value = false
          historyPrependCount.value = 0
          frontendLogger.debug(`[Progressive] Reset isHistoryPrepending=false`)
        }, 100)
      }
    } catch (error) {
      console.error('[Progressive] Error loading history:', error)
    } finally {
      loadingHistory.value = false
    }
  }

  /**
   * Apply the newest page without dropping what it cannot contain: unsent bubbles,
   * messages newer than the page, and older history already scrolled into view.
   */
  const mergeLatestPage = (page: Message[], pageHasMore: boolean) => {
    const time = (m: Message) => new Date(m.createdAt).getTime()
    const sorted = [...page].sort((a, b) => time(a) - time(b))
    const pageIds = new Set(sorted.map(m => m.id))
    // No overlap means more than a page arrived meanwhile: keeping old history would leave a hole
    const overlaps = messages.value.some(m => pageIds.has(m.id))
    const oldest = sorted[0] ? time(sorted[0]) : 0
    const last = sorted[sorted.length - 1]
    const newest = last ? time(last) : 0
    // A temp bubble whose send is in the page was stored after all (its response or echo was lost)
    const stored = new Set(sorted.map(correlationIdOf).filter(Boolean))
    const kept = messages.value.filter(m => {
      if (pageIds.has(m.id)) {return false}
      if (!m.id.startsWith('temp-')) {return time(m) > newest || (overlaps && time(m) < oldest)}
      const correlationId = correlationIdOf(m)
      if (!correlationId || !stored.has(correlationId)) {return true}
      releaseBlobUrls(m)
      return false
    })

    if (!kept.some(m => time(m) < oldest && !m.id.startsWith('temp-'))) {
      hasMore.value = pageHasMore
    }
    messages.value = [...kept, ...sorted].sort((a, b) => time(a) - time(b))
  }

  /**
   * 傳統方式：一次性加載所有消息
   */
  const fetchAllMessages = async (): Promise<boolean> => {
    loading.value = true
    let succeeded = false

    try {
      const response = await authenticatedFetch(
        getApiUrl(`/api/customer-conversations/${conversationId}/messages?limit=${pageSize}`),
        {
          headers: getAuthHeaders()
        }
      )

      const data = await response.json()

      if (data.success && data.messages) {
        mergeLatestPage(data.messages, data.hasMore || false)
        succeeded = true
        loadedFromServer = true

        frontendLogger.debug(`[useCustomerMessages] Loaded ${messages.value.length} messages`)

        // 更新緩存
        const lastMessage = messages.value[messages.value.length - 1]
        const lastTime = lastMessage?.createdAt
        conversationCache.set(conversationId, {
          messageCount: messages.value.length,
          lastMessageTime: typeof lastTime === 'string' ? lastTime : new Date(lastTime || Date.now()).toISOString()
        })
      } else {
        console.error('[useCustomerMessages] Failed to load messages:', data.error)
      }
    } catch (error) {
      console.error('[useCustomerMessages] Error fetching messages:', error)
    } finally {
      loadFailed.value = !succeeded && !loadedFromServer
      loading.value = false
    }
    return succeeded
  }

  /**
   * 刷新消息（重新載入最新的）
   */
  const refreshMessages = async (): Promise<boolean> => fetchMessages()

  /**
   * 載入更多歷史消息（分頁）
   */
  const loadMoreMessages = async () => {
    if (!hasMore.value || loadingHistory.value || messages.value.length === 0) {
      return
    }

    loadingHistory.value = true

    try {
      // 獲取最舊消息的 ID
      const oldestMessage = messages.value.reduce((oldest, current) =>
        new Date(current.createdAt) < new Date(oldest.createdAt) ? current : oldest
      )

      const response = await authenticatedFetch(
        getApiUrl(`/api/customer-conversations/${conversationId}/messages?before=${oldestMessage.id}&limit=${pageSize}`),
        {
          headers: getAuthHeaders()
        }
      )

      const data = await response.json()

      if (data.success && data.messages) {
        // 將舊消息加到前面
        const olderMessages = data.messages.sort((a: Message, b: Message) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        )

        // FIX: 標記歷史前插開始
        isHistoryPrepending.value = true
        historyPrependCount.value = olderMessages.length
        frontendLogger.debug(`[loadMoreMessages] Setting isHistoryPrepending=true, count=${olderMessages.length}`)

        messages.value = [...olderMessages, ...messages.value]
        hasMore.value = data.hasMore || false

        frontendLogger.debug(`[useCustomerMessages] Loaded ${olderMessages.length} more messages`)

        // FIX: 重置標記
        setTimeout(() => {
          isHistoryPrepending.value = false
          historyPrependCount.value = 0
        }, 100)
      }
    } catch (error) {
      console.error('[useCustomerMessages] Error loading more messages:', error)
    } finally {
      loadingHistory.value = false
    }
  }

  /**
   * 發送新消息
   */
  const sendMessage = async (content: string, _mediaUrl?: string, _mediaType?: string): Promise<boolean> => {
    if (!content.trim()) {
      return false
    }

    try {
      const response = await authenticatedFetch(
        getApiUrl(`/api/customer-conversations/${conversationId}/messages`),
        {
          method: 'POST',
          headers: getAuthHeaders('POST', {
            'Content-Type': 'application/json',
          }),
          body: JSON.stringify({
            content,
            assets: [] // Note: File attachments can be added using useFileUpload composable
          })
        }
      )

      const data = await response.json()

      if (data.success) {
        frontendLogger.debug('[useCustomerMessages] Message sent successfully')
        // 注意：新消息會通過 WebSocket 實時推送，不需要手動添加
        return true
      } else {
        console.error('[useCustomerMessages] Failed to send message:', data.error)
        return false
      }
    } catch (error) {
      console.error('[useCustomerMessages] Error sending message:', error)
      return false
    }
  }

  /**
   * 發送帶附件的消息（使用正確的 customer-conversations 端點以支持 WebSocket 廣播）
   * FIX: 確保帶附件的訊息也使用 CustomerMessageDO，觸發 WebSocket 廣播
   * Phase 3: 支援 correlationId 用於 WebSocket 去重
   */
  const sendMessageWithAttachments = async (
    content: string,
    attachmentIds: string[],
    options?: {
      messageType?: 'text' | 'file'
      platform?: string
      correlationId?: string  //  Phase 3: For WebSocket deduplication
      replacesMessageId?: string  // failed message this send retries; the server accepts it once
    }
  ): Promise<{ success: boolean; message?: unknown; error?: string; code?: string }> => {
    // 允許純附件訊息（沒有文字內容）
    if (!content?.trim() && (!attachmentIds || attachmentIds.length === 0)) {
      return { success: false, error: '訊息內容或附件不能為空' }
    }

    try {
      const response = await authenticatedFetch(
        getApiUrl(`/api/customer-conversations/${conversationId}/messages`),
        {
          method: 'POST',
          headers: getAuthHeaders('POST', {
            'Content-Type': 'application/json',
          }),
          body: JSON.stringify({
            content: content?.trim() || '',
            attachmentIds,
            messageType: options?.messageType || (attachmentIds.length > 0 ? 'file' : 'text'),
            platform: options?.platform || 'system',
            correlationId: options?.correlationId || null,  //  Phase 3: For WebSocket deduplication
            replacesMessageId: options?.replacesMessageId
          })
        }
      )

      const data = await response.json()

      if (data.success) {
        frontendLogger.debug('[useCustomerMessages] Message with attachments sent successfully')
        // 注意：新消息會通過 WebSocket 實時推送給所有連接的客服
        return { success: true, message: data.message }
      } else {
        console.error('[useCustomerMessages] Failed to send message with attachments:', data.error)
        return { success: false, error: data.error, code: data.code }
      }
    } catch (error) {
      console.error('[useCustomerMessages] Error sending message with attachments:', error)
      return { success: false, error: error instanceof Error ? error.message : '發送失敗' }
    }
  }

  /**
   * The stored message of an earlier send attempt, or undefined when the server has none.
   * Throws when the history cannot be read, so the caller does not resend blindly.
   */
  const findByCorrelationId = async (correlationId: string, sentAt: number): Promise<Message | undefined> => {
    // shortcut: allows 10 minutes of client/server clock skew; an exact lookup needs a server query
    const earliest = sentAt - 10 * 60_000
    let before = ''

    for (;;) {
      const response = await authenticatedFetch(
        getApiUrl(`/api/customer-conversations/${conversationId}/messages?limit=100${before}`),
        { headers: getAuthHeaders() }
      )
      const data = await response.json()
      if (!data.success || !data.messages) {
        throw new Error(data.error || 'Failed to load messages')
      }

      const page = data.messages as Message[]
      const found = page.find(m => correlationIdOf(m) === correlationId)
      const oldest = page.reduce<Message | undefined>((min, m) =>
        !min || new Date(m.createdAt) < new Date(min.createdAt) ? m : min, undefined)
      if (found || !data.hasMore || !oldest || new Date(oldest.createdAt).getTime() < earliest) {
        return found
      }
      before = `&before=${oldest.id}`
    }
  }

  /**
   * 添加新消息到列表（用於 WebSocket 實時推送）
   * FIX: 合併式去重機制 - 解決競態條件導致的重複問題
   *
   * 競態條件場景：
   * 1. 用戶發送訊息 → 創建 temp-xxx 臨時訊息
   * 2. HTTP POST 發送到後端
   * 3. 後端創建訊息 (realId) → 廣播 WebSocket → 返回 HTTP 響應
   * 4. WebSocket 比 HTTP 響應先到達
   * 5. 如果只做 ID 去重，會添加重複訊息（因為 temp-xxx ≠ realId）
   *
   * 解決方案：當 WebSocket 訊息到達時，如果發現有相同內容的 pending 訊息，
   * 則「合併」（更新 ID）而非「添加」
   */
  const addMessage = (message: Message) => {
    // 1. 基本 ID 去重：防止完全相同的訊息被添加多次
    const existsById = messages.value.some(m => m.id === message.id)
    if (existsById) {
      frontendLogger.debug('[useCustomerMessages] Message already exists by ID, skipping:', message.id)
      return
    }

    // 2.  FIX: 合併式去重 - 檢查是否有 pending (temp-xxx) 訊息可以合併
    // 這解決了 WebSocket 比 HTTP 響應先到達的競態條件
    const correlationId = correlationIdOf(message)
    const pendingMessage = messages.value.find(m => {
      // 只檢查 temp- 開頭的訊息（pending 訊息）
      if (!m.id.startsWith('temp-')) {return false}

      // A correlation id is exact: the same text sent twice must not merge
      if (correlationId) {return correlationIdOf(m) === correlationId}

      // 內容必須相同
      if (m.content !== message.content) {return false}

      // 發送者類型必須相同
      if (m.senderType !== message.senderType) {return false}

      // 時間戳必須在合理範圍內（5秒內）
      const timeDiff = Math.abs(
        new Date(m.createdAt).getTime() - new Date(message.createdAt).getTime()
      )
      if (timeDiff > 5000) {return false}

      return true
    })

    if (pendingMessage) {
      // 找到匹配的 pending 訊息 → 合併（更新 ID 而非添加）
      frontendLogger.debug(`[useCustomerMessages] Merging WebSocket message with pending: ${pendingMessage.id} → ${message.id}`)

      // 更新 pending 訊息的關鍵字段
      pendingMessage.id = message.id
      pendingMessage.deliveryStatus = message.deliveryStatus || 'delivered'
      // FIX: 同時更新 status 為 'sent'，解決旋轉圖標不消失的問題
      // 當 WebSocket 比 HTTP 響應先到達時，handleMessageConfirmed 無法找到訊息
      // 因為 ID 已從 temp-xxx 變為 realId，所以需要在這裡設置 status
      pendingMessage.status = 'sent' as const

      // 如果 WebSocket 訊息有附件，也更新
       
      if (message.file_attachments && message.file_attachments.length > 0) {
        pendingMessage.file_attachments = message.file_attachments
        releaseBlobUrls(pendingMessage)
      }
       

      frontendLogger.debug('[useCustomerMessages] Pending message merged successfully with status=sent')
      return
    }

    // 3. 沒有匹配的 pending 訊息 → 正常添加並排序
    const newMessages = [...messages.value, message]

    // 按 createdAt 排序（升序，最舊的在前）
    newMessages.sort((a, b) => {
      const timeA = new Date(a.createdAt).getTime()
      const timeB = new Date(b.createdAt).getTime()
      return timeA - timeB
    })

    messages.value = newMessages
    frontendLogger.debug('[useCustomerMessages] Added new message via WebSocket:', message.id)
  }

  // The list goes with the view, and its bubbles' previews with it, except those still to be sent
  if (getCurrentScope()) {
    onScopeDispose(() => messages.value.filter(m => !isUnsent(m)).forEach(releaseBlobUrls))
  }

  return {
    // 數據
    messages: computed(() => messages.value),
    loading: computed(() => loading.value),
    hasMore,
    loadFailed: computed(() => loadFailed.value),
    isLoadingInitial: computed(() => isLoadingInitial.value), //  初始加載狀態
    initialLoadComplete: computed(() => initialLoadComplete.value), //  初始加載完成
    loadingHistory: computed(() => loadingHistory.value), //  歷史加載狀態
    isHistoryPrepending: computed(() => isHistoryPrepending.value), //  FIX: 歷史消息正在前插
    historyPrependCount: computed(() => historyPrependCount.value), //  FIX: 前插的消息數量

    // 方法
    fetchMessages,
    refreshMessages,
    loadMoreMessages,
    findByCorrelationId,
    sendMessage,
    sendMessageWithAttachments, //  FIX: 新增帶附件訊息發送方法（支持 WebSocket 廣播）
    addMessage
  }
}
