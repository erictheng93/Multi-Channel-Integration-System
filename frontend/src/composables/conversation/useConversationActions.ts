/**
 * useConversationActions - 對話操作 Composable
 *
 * 職責：
 * - 對話狀態操作 (關閉/重新打開)
 * - UI 操作 (滾動/導航)
 * - 消息刷新/加載
 * - 消息撤回
 *
 * 不負責：
 * - 消息狀態管理 (由 useConversationState 處理)
 * - 消息發送邏輯 (由 useMessageHandlers 處理)
 * - WebSocket 連接 (由 useWebSocketIntegration 處理)
 */

import { ref } from 'vue'
import type { ConversationState } from './useConversationState'
import type { WebSocketIntegration } from './useWebSocketIntegration'
import { messageApi } from '@/api/message'
import { createLogger } from '@/utils/logger'

const frontendLogger = createLogger('useConversationActions')

export interface ScrollTarget {
  scrollToBottom: () => void
}

// ===== Composable =====

export function useConversationActions(
  conversationId: string,
  state: ConversationState,
  websocket: WebSocketIntegration
) {
  // ===== Scroll Target Reference =====
  const scrollTarget = ref<ScrollTarget | null>(null)

  // ===== Conversation Operations =====

  /**
   * 撤回消息
   *
   * @returns success 與後端錯誤訊息（如「已超過可撤回時間」），供 UI toast 顯示
   */
  async function recallMessage(messageId: string): Promise<{ success: boolean; error?: string }> {
    // 樂觀更新：確認撤回後立即顯示已撤回狀態（倒數即停），API 失敗時回滾。
    // 不做 refetch — 顯示層 merge 偏好 unified WS 物件、更新隊列會跳過訊息數
    // 不變的刷新，refetch 的結果到不了畫面；就地標記（三份清單）才可靠。
    const undo = state.markMessageRecalled(messageId)
    try {
      frontendLogger.debug('[ConversationActions] Recalling message:', messageId)
      const response = await messageApi.recallMessage(conversationId, { messageId })
      if (!response.success) {
        undo?.()
        return { success: false, error: response.error || undefined }
      }

      frontendLogger.debug('[ConversationActions] Message recalled')
      return { success: true }
    } catch (error) {
      undo?.()
      console.error('[ConversationActions] Failed to recall message:', error)
      return {
        success: false,
        error: error instanceof Error ? error.message : undefined
      }
    }
  }

  // ===== UI Operations =====

  /**
   * 滾動到底部（最新消息）
   */
  function scrollToBottom() {
    if (scrollTarget.value?.scrollToBottom) {
      scrollTarget.value.scrollToBottom()
      frontendLogger.debug('[ConversationActions] Scrolled to bottom')
    } else {
      console.warn('[ConversationActions] Scroll target not available')
    }
  }

  /**
   * 設置滾動目標引用（由容器組件調用）
   */
  function setScrollTarget(target: ScrollTarget) {
    scrollTarget.value = target
  }

  // ===== Message Loading =====

  /**
   * 刷新消息
   */
  async function refreshMessages() {
    try {
      frontendLogger.debug('[ConversationActions] Refreshing messages...')

      // Priority 1: 如果 WebSocket 斷開，嘗試重連
      if (websocket.unifiedConnectionState.value === 'error' ||
          websocket.unifiedConnectionState.value === 'disconnected') {
        frontendLogger.debug('[ConversationActions] Reconnecting WebSocket...')
        // The HTTP fetch below does not need the socket
        await websocket.reconnect().catch(error => {
          console.error('[ConversationActions] WebSocket reconnect failed:', error)
        })
      }

      // Priority 2: always fetch, a connected socket replays nothing. Applied immediately
      // because the queued update skips a list whose length did not change.
      await state.refreshMessagesAfterReconnection()

      frontendLogger.debug('[ConversationActions] Messages refreshed')
    } catch (error) {
      console.error('[ConversationActions] Failed to refresh messages:', error)
      throw error
    }
  }

  /**
   * 加載更多歷史消息
   */
  async function loadMoreMessages() {
    try {
      frontendLogger.debug('[ConversationActions] Loading more messages...')
      await state.loadMoreMessages()
      frontendLogger.debug('[ConversationActions] More messages loaded')
    } catch (error) {
      console.error('[ConversationActions] Failed to load more messages:', error)
      throw error
    }
  }

  // ===== Scroll Event Handling =====

  /**
   * 處理虛擬滾動事件
   */
  function handleScroll(scrollInfo: { scrollTop: number; scrollHeight: number; clientHeight: number }) {
    const threshold = 100
    const isAtBottom = scrollInfo.scrollHeight - scrollInfo.scrollTop - scrollInfo.clientHeight < threshold

    // 可以基於滾動位置做其他邏輯
    // 例如：標記為已讀、更新 UI 狀態等

    return { isAtBottom }
  }

  // ===== 返回接口 =====

  return {
    // Conversation Operations
    recallMessage,

    // UI Operations
    scrollToBottom,
    setScrollTarget,

    // Message Loading
    refreshMessages,
    loadMoreMessages,

    // Scroll Handling
    handleScroll
  }
}

export type ConversationActions = ReturnType<typeof useConversationActions>
