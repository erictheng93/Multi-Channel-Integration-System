/**
 * useMessageHandlers - 消息處理邏輯 Composable
 *
 * 職責：
 * - 處理消息發送流程 (handleMessageSent, handleMessagePending)
 * - 處理樂觀更新 (optimistic updates)
 * - 處理上傳進度追蹤 (handleUploadProgress)
 * - 處理消息確認/失敗 (handleMessageConfirmed, handleMessageFailed)
 * - 處理消息重試邏輯 (retryFailedMessage)
 * - 追蹤已發送消息 ID（避免重複）
 *
 * 不負責：
 * - 消息列表狀態管理 (由 useConversationState 處理)
 * - WebSocket 廣播 (由 useWebSocketIntegration 處理)
 * - UI 滾動/導航 (由 useConversationActions 處理)
 */

import { ref } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useFileUploadProgress } from '@/composables/message-input/useFileUploadProgress'
import { useToast } from '@/composables/useToast'
import type { Message, FileAttachmentData } from '@/types'
import type { ConversationState } from './useConversationState'
import { correlationIdOf, releaseBlobUrls } from './messageMetadata'
import { forgetUnsent, takeUnsent, trackUnsent } from './unsentMessages'
import { createLogger } from '@/utils/logger'

const frontendLogger = createLogger('useMessageHandlers')

// ===== 類型定義 =====

export interface MessagePendingData {
  tempId: string
  correlationId?: string  //  Phase 2: 新增 Correlation ID 支援
  content: string
  attachments: Array<{
    name: string
    size: number
    blobUrl?: string
    isImage: boolean
    fileType: string
    typeColor: string
  }>
  status: 'uploading' | 'sending'
  uploadProgress?: number
}

export interface UploadProgressData {
  tempId: string
  correlationId?: string  //  Phase 2: 新增 Correlation ID 支援
  progress: number
  status: 'uploading' | 'sending'
}

export interface MessageConfirmedData {
  tempId: string
  realId: string
  correlationId?: string  //  Phase 2: 新增 Correlation ID 支援
  // 撤回窗口：後端回傳 'buffered' + recallDeadline 時，氣泡需進入倒數狀態
  deliveryStatus?: string
  recallDeadline?: string | null
  file_attachments?: FileAttachmentData[]
}

type ConfirmedStatus = 'buffered' | 'pending' | 'sent' | 'delivered' | 'failed' | 'partial'

/**
 * Phase 2: 待處理訊息資訊（用於 Correlation ID 追蹤）
 */
export interface PendingMessageInfo {
  tempId: string
  correlationId: string
  content: string
  createdAt: number
}

export interface MessageFailedData {
  tempId: string
  correlationId?: string  //  Phase 2: 新增 Correlation ID 支援
  error: string
  retryData?: {
    content: string
    attachments: RetryAttachment[]
  }
}

export interface RetryAttachment {
  name: string
  size: number
  file: File
  blobUrl?: string
  isImage: boolean
  fileType: string
  typeColor: string
}

export interface MessageSentData {
  content: string
  attachments: unknown[]
  file_attachments?: FileAttachmentData[]
}

// ===== Composable =====

export function useMessageHandlers(
  conversationId: string,
  state: ConversationState
) {
  const authStore = useAuthStore()
  const { showSuccess, showError } = useToast()
  const { uploadAttachmentWithProgress } = useFileUploadProgress(ref(conversationId))

  // ===== 狀態追蹤 =====

  /**
   * FIX: 雙重 ID 標記機制 - 解決消息確認與 WebSocket 廣播的競態條件
   * pendingMessageIds: 追蹤正在發送的臨時訊息 ID (tempId)
   * sentMessageIds: 追蹤已確認的真實訊息 ID (realId)
   * 這樣即使 WebSocket 廣播先於 HTTP 響應到達，也能正確跳過重複消息
   */
  const pendingMessageIds = new Set<string>()  //  新增：臨時 ID 集合
  const sentMessageIds = new Set<string>()

  /**
   * Phase 2: Correlation ID 追蹤機制
   * pendingByCorrelationId: 通過 correlationId 追蹤待處理訊息
   * correlationToRealId: correlationId 到 realId 的映射（用於 WebSocket 匹配）
   *
   * 這是業界標準做法（Slack, Discord, WhatsApp 等都使用類似機制）
   * 提供 100% 可靠的前後端訊息關聯
   */
  const pendingByCorrelationId = new Map<string, PendingMessageInfo>()
  const correlationToRealId = new Map<string, string>()

  /**
   * 追蹤用戶活動時間（用於輪詢優化）
   */
  const lastUserActivity = ref(Date.now())

  // ===== 核心消息處理器 =====

  /**
   * 處理消息發送（向後兼容事件，主要用於日誌）
   */
  function handleMessageSent(data: MessageSentData) {
    frontendLogger.debug('[MessageHandlers] handleMessageSent called (backward compatibility event)')
    trackUserActivity()

    if (!data.content?.trim() && (!data.file_attachments || data.file_attachments.length === 0)) {
      console.warn('[MessageHandlers] Empty message content and no attachments, skipping')
      return
    }

    frontendLogger.debug('[MessageHandlers] handleMessageSent completed - message already in UI via handleMessagePending')
  }

  /**
   * 處理消息開始發送（樂觀更新）
   *
   * Phase 2: 支援 Correlation ID 追蹤
   */
  function handleMessagePending(data: MessagePendingData) {
    frontendLogger.debug('[MessageHandlers] Message pending - showing immediately:', data.tempId)
    trackUserActivity()

    // Phase 2: 生成或使用傳入的 correlationId
    const correlationId = data.correlationId || `corr-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`

    // FIX: 立即標記 tempId，防止 WebSocket 廣播重複
    pendingMessageIds.add(data.tempId)
    frontendLogger.debug(`[MessageHandlers] Added to pendingMessageIds: ${data.tempId}`)

    // Phase 2: 記錄到 correlationId Map
    pendingByCorrelationId.set(correlationId, {
      tempId: data.tempId,
      correlationId,
      content: data.content,
      createdAt: Date.now()
    })
    frontendLogger.debug(`[MessageHandlers] Added to pendingByCorrelationId: ${correlationId}`)

    // 創建樂觀訊息，立即顯示給用戶
    const optimisticMessage: Message = {
      id: data.tempId,
      conversationId,
      senderId: authStore.currentAgent?.id || 'unknown',
      senderType: 'agent' as const,
      content: data.content,
      messageType: data.attachments.length > 0 ? ('file' as const) : ('text' as const),
      platform: state.conversation.value?.platform || 'line',
      timestamp: Date.now(),
      createdAt: Date.now(),
      status: 'pending' as const,
      deliveryStatus: 'pending' as const,
      senderName:
        authStore.currentAgent?.displayName || authStore.currentAgent?.name || '我',
      // 保存附件資訊（包含 blobUrl）供顯示
      metadata: {
        correlationId,  //  Phase 2: 儲存 correlationId
        uploadStatus: data.status, // 'uploading' | 'sending'
        uploadProgress: data.uploadProgress || 0,
        pendingAttachments: data.attachments.map(a => ({
          name: a.name,
          size: a.size,
          blobUrl: a.blobUrl,
          isImage: a.isImage,
          fileType: a.fileType,
          typeColor: a.typeColor
        }))
      } as Record<string, unknown>
    }

    // 立即添加到訊息列表
    state.addMessage(optimisticMessage)
    trackUnsent({
      message: optimisticMessage,
      customerName: state.conversation.value?.customer?.name,
      handlers: {
        'upload-progress': handleUploadProgress,
        'message-confirmed': handleMessageConfirmed,
        'message-failed': handleMessageFailed
      }
    })

    frontendLogger.debug('[MessageHandlers] Optimistic message added to UI with correlationId:', correlationId)
  }

  /**
   * Put back the bubbles still sending or failed when the agent left this conversation.
   * Call after the history is loaded, so a send the server did store is not shown twice.
   */
  function restoreUnsentMessages() {
    for (const message of takeUnsent(conversationId, authStore.currentAgent?.id, state.messages.value)) {
      const correlationId = correlationIdOf(message)
      if (correlationId) {
        pendingMessageIds.add(message.id)
        pendingByCorrelationId.set(correlationId, {
          tempId: message.id,
          correlationId,
          content: message.content,
          createdAt: new Date(message.createdAt).getTime()
        })
      }
      state.addMessage(message)
    }
  }

  /**
   * 處理上傳進度更新
   */
  function handleUploadProgress(data: UploadProgressData) {
    frontendLogger.debug(`[MessageHandlers] Upload progress: ${data.progress}% - ${data.status}`)

    const messageList = state.httpMessages.messages.value
    const message = messageList.find(m => m.id === data.tempId)

    if (message) {
      // 根據狀態設置有效的 DeliveryStatus
      const deliveryStatus =
        data.status === 'sending' ? ('sending' as const) : ('pending' as const)
      message.status = deliveryStatus
      message.deliveryStatus = deliveryStatus

      // 在 metadata 中儲存實際上傳狀態
      if (message.metadata && typeof message.metadata === 'object') {
        const meta = message.metadata as Record<string, unknown>
        meta.uploadProgress = data.progress
        meta.uploadStatus = data.status // 'uploading' | 'sending'
      }
    }
  }

  /**
   * 處理消息發送成功確認
   *
   * Phase 1 Fix: 處理 WebSocket 與 HTTP 響應的競態條件
   * Phase 2: 支援 Correlation ID 追蹤
   *
   * 場景：當 WebSocket 廣播比 HTTP 響應先到達時：
   * 1. WebSocket 會添加一個帶有 realId 的訊息
   * 2. HTTP 響應到達時，樂觀訊息 (tempId) 仍然存在
   * 3. 如果直接更新 tempId → realId，會造成重複
   *
   * 解決方案：檢測 realId 是否已存在，若存在則刪除樂觀訊息
   */
  function handleMessageConfirmed(data: MessageConfirmedData) {
    frontendLogger.debug('[MessageHandlers] Message confirmed:', data.tempId, '->', data.realId)

    // 撤回窗口（ADR-0003）：後端回傳 'buffered' 時訊息尚未推送平台，
    // 必須保留 buffered + recallDeadline 讓氣泡進入可撤回倒數，不可標記為已送達
    const isBufferedConfirm = data.deliveryStatus === 'buffered' && !!data.recallDeadline
    // 'failed' / 'partial' are what the platform actually did; 'pending' means unknown
    const reported = data.deliveryStatus
    const confirmedStatus: ConfirmedStatus = isBufferedConfirm
      ? 'buffered'
      : reported === 'failed' || reported === 'partial' || reported === 'pending'
        ? reported
        : 'sent'

    // A message_updated that already landed on the real message outranks an unsettled answer.
    // A temp bubble's 'failed' is only this tab's guess, so it never outranks the server.
    const applyConfirmedStatus = (message: Message, fromServer = true) => {
      const current = message.deliveryStatus
      const settled = fromServer && (current === 'failed' || current === 'partial' ||
        ((reported === 'pending' || reported === 'buffered') && (current === 'sent' || current === 'delivered')))
      const status = settled && reported !== 'sent'
        ? current as ConfirmedStatus
        : confirmedStatus
      message.status = status
      message.deliveryStatus = status
      if (isBufferedConfirm) {
        message.recallDeadline = data.recallDeadline
      }
    }

    // FIX: 轉移標記從 tempId 到 realId
    forgetUnsent(data.tempId)
    pendingMessageIds.delete(data.tempId)
    sentMessageIds.add(data.realId)
    frontendLogger.debug(`[MessageHandlers] Transferred: ${data.tempId} → ${data.realId}`)
    frontendLogger.debug(`[MessageHandlers] pendingIds: ${pendingMessageIds.size}, sentIds: ${sentMessageIds.size}`)

    // Phase 2: 處理 Correlation ID 追蹤
    // 優先使用傳入的 correlationId，否則根據 tempId 查找
    let correlationId = data.correlationId
    if (!correlationId) {
      // 從 pendingByCorrelationId 中查找對應的 correlationId
      for (const [corrId, info] of pendingByCorrelationId.entries()) {
        if (info.tempId === data.tempId) {
          correlationId = corrId
          break
        }
      }
    }

    if (correlationId) {
      const confirmedCorrelationId = correlationId
      pendingByCorrelationId.delete(confirmedCorrelationId)
      correlationToRealId.set(confirmedCorrelationId, data.realId)
      frontendLogger.debug(`[MessageHandlers] Correlation: ${confirmedCorrelationId} → ${data.realId}`)

      // 定時清理 correlation 映射
      setTimeout(() => {
        correlationToRealId.delete(confirmedCorrelationId)
        frontendLogger.debug(`[MessageHandlers] Cleaned up correlationToRealId: ${confirmedCorrelationId}`)
      }, 5 * 60 * 1000)
    }

    // 定時清理（5分鐘後移除）
    setTimeout(
      () => {
        sentMessageIds.delete(data.realId)
        frontendLogger.debug(`[MessageHandlers] Cleaned up sentMessageIds: ${data.realId}`)
      },
      5 * 60 * 1000
    )

    const messageList = state.httpMessages.messages.value

    // Phase 1 Fix: 檢查 WebSocket 是否已經添加了 realId 訊息
    const existingRealMessage = messageList.find(m => m.id === data.realId)
    const pendingMessage = messageList.find(m => m.id === data.tempId)

    if (existingRealMessage && pendingMessage) {
      // 競態條件：WebSocket 已先添加 realId 訊息
      // 刪除樂觀訊息 (tempId)，保留 WebSocket 訊息 (realId)
      frontendLogger.debug(`[MessageHandlers] Race condition detected: WebSocket already added realId`)
      frontendLogger.debug(`[MessageHandlers] Removing duplicate pending message: ${data.tempId}`)

      releaseBlobUrls(pendingMessage)
      const pendingIndex = messageList.indexOf(pendingMessage)
      if (pendingIndex !== -1) {
        messageList.splice(pendingIndex, 1)
        frontendLogger.debug(`[MessageHandlers] Removed pending message at index ${pendingIndex}`)
      }

      // 更新 WebSocket 訊息的附件資訊（如果有）
      if (data.file_attachments && data.file_attachments.length > 0) {
         
        existingRealMessage.file_attachments = data.file_attachments
        frontendLogger.debug(`[MessageHandlers] Updated file_attachments on existing message`)
      }

      // 確保狀態正確（buffered 訊息保留倒數欄位）
      applyConfirmedStatus(existingRealMessage)

      frontendLogger.debug('[MessageHandlers] Race condition resolved - duplicate removed')
    } else if (pendingMessage) {
      // 正常流程：HTTP 響應先於 WebSocket 到達
      // 更新樂觀訊息的 ID 從 tempId 到 realId
      pendingMessage.id = data.realId
      frontendLogger.debug(`[MessageHandlers] Updated message ID: ${data.tempId} -> ${data.realId}`)

      // 更新訊息狀態（buffered 訊息保留倒數欄位，不可標記為已送達）
      applyConfirmedStatus(pendingMessage, false)

      // 如果有真實的檔案附件資料，更新它
      if (data.file_attachments && data.file_attachments.length > 0) {
         
        pendingMessage.file_attachments = data.file_attachments
      }

      // 清理臨時資料
      releaseBlobUrls(pendingMessage)
      if (pendingMessage.metadata && typeof pendingMessage.metadata === 'object') {
        const meta = pendingMessage.metadata as Record<string, unknown>
        delete meta.uploadProgress
        delete meta.uploadStatus
        delete meta.retryContent
        delete meta.error
      }

      frontendLogger.debug('[MessageHandlers] Message status updated to sent with realId')
    } else if (existingRealMessage) {
      // 邊界情況：只有 realId 訊息存在（tempId 可能已被其他機制處理）
      frontendLogger.debug(`[MessageHandlers] Only realId exists, ensuring status is correct`)
      applyConfirmedStatus(existingRealMessage)

      if (data.file_attachments && data.file_attachments.length > 0) {
         
        existingRealMessage.file_attachments = data.file_attachments
      }
    } else {
      // 邊界情況：兩個訊息都不存在（可能已被清理）
      console.warn(`[MessageHandlers] Neither tempId nor realId found in message list`)
    }
  }

  /**
   * The new_message echo of our own send proves the server stored it, even when the HTTP
   * response is late or lost. Returns false when no bubble of this tab is waiting for it.
   */
  function confirmByEcho(echo: Message, correlationId: string): boolean {
    const pending = pendingByCorrelationId.get(correlationId)
    if (!pending) {return false}
    if (!state.httpMessages.messages.value.some(m => m.id === pending.tempId)) {
      pendingByCorrelationId.delete(correlationId)
      return false
    }
    handleMessageConfirmed({
      tempId: pending.tempId,
      realId: echo.id,
      correlationId,
      deliveryStatus: echo.deliveryStatus,
      recallDeadline: echo.recallDeadline,
      file_attachments: echo.file_attachments
    })
    return true
  }

  /**
   * 處理消息發送失敗
   */
  function handleMessageFailed(data: MessageFailedData) {
    console.error('[MessageHandlers] Message failed:', data.tempId, '-', data.error)

    const messageList = state.httpMessages.messages.value
    const message = messageList.find(m => m.id === data.tempId)

    if (message) {
      message.status = 'failed' as const
      message.deliveryStatus = 'failed' as const

      // 儲存錯誤訊息和重試資料到 metadata
      if (message.metadata && typeof message.metadata === 'object') {
        const meta = message.metadata as Record<string, unknown>
        meta.error = data.error
        // 儲存重試資料（如果有）
        if (data.retryData) {
          meta.retryContent = data.retryData.content
          meta.retryAttachments = data.retryData.attachments
        }
      }

      frontendLogger.debug('[MessageHandlers] Failed message stored with retry data:', {
        tempId: data.tempId,
        hasRetryData: !!data.retryData,
        attachmentCount: data.retryData?.attachments?.length || 0
      })
    }
  }

  /**
   * 更新樂觀消息狀態
   */
  function updateOptimisticMessageStatus(
    messageId: string,
    newStatus: 'sending' | 'sent' | 'failed'
  ) {
    const messageList = state.httpMessages.messages.value
    const message = messageList.find(m => m.id === messageId)

    if (message) {
      message.status = newStatus
      message.deliveryStatus = newStatus
      frontendLogger.debug(`[MessageHandlers] Updated message ${messageId} status to: ${newStatus}`)
    }
  }

  /**
   * 重試失敗的消息（支持附件重新上傳）
   */
  async function retryFailedMessage(messageId: string) {
    const messageList = state.httpMessages.messages.value
    // Messages from history carry only deliveryStatus
    const failedMessage = messageList.find(m => m.id === messageId && (m.status ?? m.deliveryStatus) === 'failed')

    if (!failedMessage) {
      console.warn('[MessageHandlers] Failed message not found:', messageId)
      return
    }

    frontendLogger.debug('[MessageHandlers] Retrying failed message:', messageId)

    // 從 metadata 獲取重試資料
    // (history rows hold it as a JSON string, which cannot be written to)
    const meta = typeof failedMessage.metadata === 'object'
      ? failedMessage.metadata as Record<string, unknown>
      : undefined
    const retryContent = (meta?.retryContent as string) || failedMessage.content
    const retryAttachments = (meta?.retryAttachments as RetryAttachment[]) || []
    const hasAttachments = retryAttachments.length > 0

    // A delivery failure keeps no File objects: resending would silently drop the attachments
    if (!hasAttachments && (failedMessage.file_attachments?.length || failedMessage.messageType === 'file')) {
      showError('這則訊息含有附件，請重新選擇檔案後傳送')
      return
    }

    frontendLogger.debug('[MessageHandlers] Retry data:', {
      content: retryContent,
      attachmentCount: retryAttachments.length
    })

    // Update status to sending/uploading
    if (hasAttachments) {
      failedMessage.status = 'pending' as const
      failedMessage.deliveryStatus = 'pending' as const
      if (meta) {
        meta.uploadStatus = 'uploading'
        meta.uploadProgress = 0
      }
    } else {
      updateOptimisticMessageStatus(messageId, 'sending')
    }

    try {
      // A temp- bubble may have been stored with its response lost: ask before sending again
      const previousId = meta?.correlationId as string | undefined
      if (messageId.startsWith('temp-') && previousId) {
        let stored: Message | undefined
        try {
          stored = await state.httpMessages.findByCorrelationId(
            previousId, new Date(failedMessage.createdAt).getTime()
          )
        } catch (checkError) {
          console.error('[MessageHandlers] Could not check whether the message was sent:', checkError)
          updateOptimisticMessageStatus(messageId, 'failed')
          showError('無法確認訊息是否已送出，為避免重複傳送，請稍後再試')
          return
        }
        if (stored) {
          handleMessageConfirmed({
            tempId: messageId,
            realId: stored.id,
            correlationId: previousId,
            deliveryStatus: stored.deliveryStatus,
            recallDeadline: stored.recallDeadline,
            file_attachments: stored.file_attachments
          })
          if (stored.deliveryStatus === 'failed') {
            showError('訊息發送失敗，請再試一次')
          } else {
            showSuccess('訊息先前已送出')
          }
          return
        }
      }

      const attachmentIds: string[] = []

      // 如果有附件，重新上傳
      if (hasAttachments) {
        frontendLogger.debug('[MessageHandlers] Re-uploading attachments...')
        const totalFiles = retryAttachments.length
        let completedFiles = 0

        for (const attachment of retryAttachments) {
          try {
            // 使用原始檔案物件重新上傳
            const result = await uploadAttachmentWithProgress(attachment, progress => {
              if (meta) {
                const overallProgress = Math.round(
                  ((completedFiles + progress / 100) / totalFiles) * 100
                )
                meta.uploadProgress = overallProgress
              }
            })

            if (result.success && result.data?.attachmentId) {
              attachmentIds.push(result.data.attachmentId)
              completedFiles++
              frontendLogger.debug(`[MessageHandlers] Attachment uploaded: ${attachment.name}`)
            } else {
              throw new Error(result.error || '上傳失敗')
            }
          } catch (uploadError) {
            console.error('[MessageHandlers] Attachment re-upload failed:', uploadError)
            updateOptimisticMessageStatus(messageId, 'failed')
            if (meta) {
              meta.error = `重試上傳失敗: ${attachment.name}`
            }
            showError(`檔案 ${attachment.name} 重試上傳失敗`)
            return
          }
        }

        // 上傳完成，更新狀態
        if (meta) {
          meta.uploadStatus = 'sending'
          meta.uploadProgress = 100
        }
      }

      // The echo or a history refresh may have confirmed the bubble while we were waiting
      if (!state.httpMessages.messages.value.some(m => m.id === messageId)) {return}

      // 發送訊息
      updateOptimisticMessageStatus(messageId, 'sending')

      // Registered before the request so the new_message echo is recognised as our own
      // (the server stores only this form of id, and the bubble keeps its latest attempt's)
      const correlationId = `corr-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
      if (meta) {
        meta.correlationId = correlationId
      }
      pendingByCorrelationId.set(correlationId, {
        tempId: messageId, correlationId, content: retryContent, createdAt: Date.now()
      })
      const response = await state.httpMessages.sendMessageWithAttachments(retryContent, attachmentIds, {
        messageType: attachmentIds.length > 0 ? 'file' : 'text',
        platform: 'line',
        correlationId,
        // A temp- bubble never reached the server, so there is no stored message to replace
        replacesMessageId: messageId.startsWith('temp-') ? undefined : messageId
      })
      // Already confirmed by the echo: a lost response is not a failure
      // (the entry otherwise stays, so a late echo can still confirm the bubble)
      const success = response.success || correlationToRealId.has(correlationId)
      const sent = response.message as Message | undefined

      if (response.code === 'MESSAGE_NOT_RETRYABLE') {
        // Retried from another tab, or an earlier response was lost
        updateOptimisticMessageStatus(messageId, 'failed')
        const current = failedMessage.metadata as unknown
        failedMessage.metadata = {
          ...(typeof current === 'object' ? current as Record<string, unknown> : {}),
          retriedBy: true
        }
        showError('這則訊息已重新傳送過或無法再重試')
        await state.refreshMessagesAfterReconnection().catch(refreshError => {
          console.error('[MessageHandlers] Refresh after refused retry failed:', refreshError)
        })
      } else if (success) {
        // The bubble takes the new message's id, outcome and recall window
        if (sent?.id) {
          handleMessageConfirmed({
            tempId: messageId,
            realId: sent.id,
            correlationId,
            deliveryStatus: sent.deliveryStatus,
            recallDeadline: sent.recallDeadline,
            file_attachments: sent.file_attachments
          })
        } else {
          updateOptimisticMessageStatus(messageId, 'sent')
        }
        // 清理重試資料
        releaseBlobUrls(failedMessage)
        if (meta) {
          delete meta.retryContent
          delete meta.uploadStatus
          delete meta.uploadProgress
          delete meta.error
        }
        if (sent?.deliveryStatus === 'failed') {
          showError('訊息重試發送失敗，請再試一次')
        } else if (sent?.deliveryStatus === 'partial') {
          showError('訊息僅部分送達，請確認缺漏內容')
        } else {
          showSuccess('訊息重試發送成功')
        }
      } else {
        updateOptimisticMessageStatus(messageId, 'failed')
        if (meta) {
          meta.error = '重試發送失敗'
        }
        console.error('[MessageHandlers] Retry send failed')
        showError('訊息重試發送失敗，請再試一次')
      }
    } catch (error) {
      updateOptimisticMessageStatus(messageId, 'failed')
      console.error('[MessageHandlers] Exception during retry:', error)
      showError('重試時發生錯誤，請稍後再試')
    }
  }

  /**
   * Phase 2: 增強版 - 檢查消息是否已發送
   *
   * 檢查順序（優先級從高到低）：
   * 1. correlationId 直接匹配 - 最可靠（Phase 2 新增）
   * 2. correlationId 對應的 realId - 用於 WebSocket 匹配（Phase 2 新增）
   * 3. messageId 在 sentMessageIds 中
   * 4. messageId 在 pendingMessageIds 中（tempId）
   * 5. 根據 tempId 查找對應的 pending 訊息（向後兼容）
   *
   * @param messageId - 訊息 ID（可能是 tempId 或 realId）
   * @param correlationId - 可選的 Correlation ID（Phase 2/3 使用）
   */
  function isSentMessage(messageId: string, correlationId?: string): boolean {
    // Phase 2: 優先使用 correlationId 檢查（最可靠）
    if (correlationId) {
      // 檢查是否有正在發送的訊息使用此 correlationId
      if (pendingByCorrelationId.has(correlationId)) {
        frontendLogger.debug(`[MessageHandlers] Message found by correlationId (pending): ${correlationId}`)
        return true
      }

      // 檢查 correlationId 對應的 realId
      const mappedRealId = correlationToRealId.get(correlationId)
      if (mappedRealId && (mappedRealId === messageId || sentMessageIds.has(mappedRealId))) {
        frontendLogger.debug(`[MessageHandlers] Message found by correlationId (confirmed): ${correlationId} → ${mappedRealId}`)
        return true
      }
    }

    // 原有邏輯：檢查 messageId
    const inPending = pendingMessageIds.has(messageId)
    const inSent = sentMessageIds.has(messageId)

    if (inPending || inSent) {
      frontendLogger.debug(`[MessageHandlers] Message ${messageId} found in:`, {
        pending: inPending,
        sent: inSent
      })
      return true
    }

    // Phase 2: 額外檢查 - 根據 messageId 查找是否是某個 correlation 的 realId
    for (const [corrId, realId] of correlationToRealId.entries()) {
      if (realId === messageId) {
        frontendLogger.debug(`[MessageHandlers] Message ${messageId} found via correlation mapping: ${corrId}`)
        return true
      }
    }

    return false
  }

  /**
   * Phase 2: 根據 correlationId 查找 tempId
   * 用於 WebSocket 訊息匹配（Phase 3 後端支援後使用）
   */
  function getTempIdByCorrelationId(correlationId: string): string | undefined {
    const pending = pendingByCorrelationId.get(correlationId)
    return pending?.tempId
  }

  /**
   * Phase 2: 根據 correlationId 查找 realId
   * 用於 WebSocket 訊息匹配（Phase 3 後端支援後使用）
   */
  function getRealIdByCorrelationId(correlationId: string): string | undefined {
    return correlationToRealId.get(correlationId)
  }

  /**
   * 追蹤用戶活動
   */
  function trackUserActivity() {
    lastUserActivity.value = Date.now()
  }

  // ===== 返回接口 =====

  return {
    // Event Handlers
    handleMessageSent,
    handleMessagePending,
    restoreUnsentMessages,
    handleUploadProgress,
    handleMessageConfirmed,
    handleMessageFailed,
    confirmByEcho,

    // Message Operations
    retryFailedMessage,
    updateOptimisticMessageStatus,

    // Utility
    isSentMessage,
    trackUserActivity,
    lastUserActivity,

    // Phase 2: Correlation ID 相關函數
    getTempIdByCorrelationId,
    getRealIdByCorrelationId,

    // Internal State (for testing)
    pendingMessageIds,
    sentMessageIds,
    // Phase 2: 暴露 correlation 追蹤供測試和調試
    pendingByCorrelationId,
    correlationToRealId
  }
}

export type MessageHandlers = ReturnType<typeof useMessageHandlers>
