import type { Ref } from 'vue'
import type { Conversation, ConversationFilters } from '@/types'
import type { WebSocketMessage } from '@/services/websocketClient'
import type { ConversationStatus } from '@/constants/conversation-status'
import { conversationApi } from '@/api/conversations'
import { conversationCache } from '@/services/cacheManager'
import { normalizeTeamId } from '@/utils/type-normalization'
import { useAuthStore } from '../auth'
import { applyCustomerUpdate, computeStatsFromConversations } from './helpers'
import type { LiffConversation, ConversationStats, TransferredConversationState, ReceivedConversationState } from './types'
import type { Platform, CustomerUpdatedPayload } from '@/types'
import { nowISO } from '@/utils/timestamp'
import { createLogger } from '@/utils/logger'

const frontendLogger = createLogger('realtimeHandler')

export interface RealtimeHandlerDeps {
  conversations: Ref<Conversation[]>
  currentConversation: Ref<Conversation | null>
  transferredConversation: Ref<TransferredConversationState | null>
  receivedConversation: Ref<ReceivedConversationState | null>
  stats: Ref<ConversationStats>
  lastUpdateTime: Ref<Date | null>
  activeFilters: Ref<ConversationFilters>
  error: Ref<string | null>
  loadError: Ref<string | null>

  // Store helper functions
  updateConversationFromWebSocketMessage: (
    _conversationId: string,
    _messageData: {
      content?: string
      messageType?: string
      timestamp?: string | number
      sender?: { id?: string; name?: string; role?: string }
      senderType?: 'customer' | 'agent'
      senderId?: string
      platform?: string
      awaitingSince?: string | null
    },
    _options?: { incrementUnread?: boolean; moveToTop?: boolean }
  ) => boolean
  updateConversationStatus: (
    _conversationId: string,
    _updates: Partial<Pick<Conversation, 'status' | 'assignedTeamId' | 'unreadCount' | 'assignedTeam' | 'awaitingSince' | 'unreadFloorAt'>>
  ) => boolean
  updateConversationsIncrementally: (_newConversations: Conversation[], _logChanges?: boolean) => void
  updateStatsFromConversations: () => void
  /** Per-conversation counter the store bumps on every local unread write; returns the new value */
  bumpUnreadGeneration: (_conversationId: string) => number
  getUnreadGeneration: (_conversationId: string) => number
}

// Delay before follow-up poll to reconcile pending conversations
const PENDING_RECONCILIATION_DELAY = 5000

export function createRealtimeHandler(deps: RealtimeHandlerDeps) {
  const {
    conversations,
    currentConversation,
    transferredConversation,
    receivedConversation,
    stats,
    lastUpdateTime,
    activeFilters,
    error,
    loadError,
    updateConversationFromWebSocketMessage,
    updateConversationStatus,
    updateConversationsIncrementally,
    updateStatsFromConversations,
    bumpUnreadGeneration,
    getUnreadGeneration
  } = deps

  // Pending reconciliation timer (debounced)
  let pendingReconciliationTimer: ReturnType<typeof setTimeout> | null = null

  /**
   * Schedule a follow-up API poll to reconcile pending conversations.
   * Debounced: multiple calls within the delay window result in a single poll.
   *
   * Why this works: pollConversations() → updateConversationsIncrementally()
   * replaces the entire conversation list with API data. Since pending conversations
   * don't exist in the DB, they are naturally removed during the list replacement.
   */
  const schedulePendingReconciliation = () => {
    if (pendingReconciliationTimer) {
      clearTimeout(pendingReconciliationTimer)
    }
    pendingReconciliationTimer = setTimeout(async () => {
      pendingReconciliationTimer = null
      const hasPending = conversations.value.some(c =>
        (c as LiffConversation)._liffMetadata?.isPending
      )
      if (hasPending) {
        frontendLogger.debug('[ConversationsStore] Pending reconciliation: triggering follow-up poll (5s)')
        await pollConversations()
      }
    }, PENDING_RECONCILIATION_DELAY)
    frontendLogger.debug('[ConversationsStore] Scheduled pending reconciliation in 5s')
  }

  const buildPollFilters = (): Record<string, unknown> => {
    const f = activeFilters.value
    const cleanFilters: Record<string, unknown> = {}
    if (f.scope) { cleanFilters.scope = f.scope }
    if (f.awaiting) { cleanFilters.awaiting = f.awaiting }
    if (f.status) { cleanFilters.status = f.status }
    if (f.platform) { cleanFilters.platform = f.platform }
    if (f.teamId) { cleanFilters.teamId = f.teamId }
    if (f.search) { cleanFilters.search = f.search }
    if (f.tagIds && f.tagIds.length > 0) { cleanFilters.tagIds = f.tagIds }
    if (f.customerName) { cleanFilters.customerName = f.customerName }
    if (f.updatedAfter) { cleanFilters.updatedAfter = f.updatedAfter }
    if (f.updatedBefore) { cleanFilters.updatedBefore = f.updatedBefore }
    return cleanFilters
  }

  /**
   * 轮询对话数据（HTTP 备份机制）
   */
  const pollConversations = async () => {
    try {
      // Build query params respecting activeFilters so polling doesn't overwrite filtered views
      const cleanFilters = buildPollFilters()
      const filterSnapshot = JSON.stringify(cleanFilters)

      const response = await conversationApi.list({
        page: 1,
        pageSize: 50,
        ...cleanFilters
      })

      // The scope/filters changed while this poll was in flight: its rows belong to the old
      // view, and clearing loadError would hide a failure of the newer foreground fetch.
      if (JSON.stringify(buildPollFilters()) !== filterSnapshot) {
        frontendLogger.debug('[ConversationsStore] Discarding stale poll result (filters changed)')
        return
      }

      if (response.success && response.data) {
        const conversationList = Array.isArray(response.data)
          ? response.data
          : response.data.items || []

        // 使用智能增量更新
        updateConversationsIncrementally(conversationList, true)
        lastUpdateTime.value = new Date()
        // A successful refresh supersedes an earlier fetch failure, otherwise a now-empty
        // list would keep showing the error instead of the valid empty state.
        loadError.value = null

        // 更新统计信息
        stats.value = computeStatsFromConversations(conversationList)
      }

    } catch (err) {
      console.error('[ConversationsStore] Polling failed:', err)
      error.value = '数据同步失败'
    }
  }

  /**
   * 處理實時更新事件（Phase B4 - 直接更新）
   * 從全局 WebSocket Store 接收事件並直接更新本地狀態
   * 避免不必要的 HTTP 輪詢
   */
  const handleRealtimeUpdate = (message: WebSocketMessage) => {
    frontendLogger.debug('[ConversationsStore] Real-time update:', message.type, message)

    // 提取通用數據
    const data = message.data as Record<string, unknown> | undefined
    const conversationId = message.conversationId || (data?.conversationId as string)

    switch (message.type) {
      case 'new_message':
      case 'message_sent':
      case 'message_delivered': {
        // Phase B4: 直接更新對話列表，無需 HTTP 輪詢
        if (conversationId) {
          const messageContent = data?.content as string
          const messageType = data?.messageType as string
          const timestamp = message.timestamp || data?.timestamp as string | number
          const sender = data?.sender as { id?: string; name?: string; role?: string } | undefined
          const senderType = data?.senderType as 'customer' | 'agent' | undefined
          const senderId = data?.senderId as string | undefined
          const platform = data?.platform as string | undefined
          // Present on list events: the backend wait marker after this message
          const awaitingSince = data?.awaitingSince as string | null | undefined

          const updated = updateConversationFromWebSocketMessage(
            conversationId,
            {
              content: messageContent,
              messageType,
              timestamp,
              sender,
              senderType,
              senderId,
              platform,
              awaitingSince
            },
            {
              // 只有客戶發送的訊息才增加未讀計數
              incrementUnread: senderType === 'customer',
              moveToTop: true
            }
          )

          if (updated) {
            lastUpdateTime.value = new Date()
            frontendLogger.debug(`[ConversationsStore] Direct update for new_message in ${conversationId}`)
          }
        } else {
          // 沒有 conversationId，回退到輪詢
          frontendLogger.debug('[ConversationsStore] No conversationId in message, falling back to polling')
          lastUpdateTime.value = new Date()
          pollConversations()
        }
        break
      }

      case 'conversation_updated':
      case 'conversation_status_changed':
      case 'conversation_assigned': {
        // 對話狀態更新（一般指派/更新）
        // Note: Individual assignment (assignedAgentId) removed - only team assignment is supported now
        if (conversationId) {
          const status = data?.status as string | undefined
          const assignedTeamId = data?.assignedTeamId as number | undefined
          const assignedTeamName = data?.assignedTeamName as string | undefined

          const updates: Partial<Pick<Conversation, 'status' | 'assignedTeamId' | 'assignedTeam' | 'unreadCount' | 'awaitingSince' | 'unreadFloorAt'>> = {}
          if (status) { updates.status = status as Conversation['status'] }
          // A delivery after the recall window cleared the wait marker (backend broadcastWaitMarker)
          if (data && 'awaitingSince' in data) { updates.awaitingSince = data.awaitingSince as string | null }
          // A close or reopen moved the floor the detail view measures the open wait against
          if (data && 'unreadFloorAt' in data) { updates.unreadFloorAt = data.unreadFloorAt as string | null }
          // 已結案的對話對所有客服都算 0 未讀（後端同規則）
          if (status === 'closed') { updates.unreadCount = 0 }
          if (assignedTeamId !== undefined) {
            updates.assignedTeamId = assignedTeamId
            if (assignedTeamId) {
              updates.assignedTeam = {
                id: assignedTeamId,
                name: assignedTeamName || `Team ${assignedTeamId}`,
                description: null
              }
            } else {
              updates.assignedTeam = undefined
            }
          }

          // 列表裡沒有這筆、但它變成未結案（例如客戶傳訊自動重新開啟）→ 需要重新抓取，
          // 讓它出現在「處理中」分頁（對話頁的 currentConversation 仍照常直接更新）
          const reopenedOutsideList = Boolean(status && status !== 'closed') &&
            !conversations.value.some(c => c.id === conversationId)
          // Reopened while shown as closed (badge zeroed by the close) → its per-agent unread must be re-read
          const wasClosed = (conversations.value.find(c => c.id === conversationId)
            ?? (currentConversation.value?.id === conversationId ? currentConversation.value : undefined))?.status === 'closed'
          const reopenedInView = Boolean(status && status !== 'closed') && wasClosed
          if (Object.keys(updates).length > 0) {
            updateConversationStatus(conversationId, updates)
            lastUpdateTime.value = new Date()
            frontendLogger.debug(`[ConversationsStore] Direct status update for ${conversationId}`, { assignedTeamName })
          }
          if (reopenedOutsideList || Object.keys(updates).length === 0) {
            pollConversations()
          } else if (reopenedInView) {
            void refreshUnreadCount(conversationId)
          }
        } else {
          pollConversations()
        }
        break
      }

      case 'conversation_unassigned': {
        // 對話取消指派 - 清除團隊指派
        // Note: Individual assignment (assignedAgentId) removed - only team assignment is supported now
        if (conversationId) {
          const previousTeamId = data?.previousTeamId as number | undefined
          const previousTeamName = data?.previousTeamName as string | undefined

          frontendLogger.debug('[ConversationsStore] Conversation unassigned', {
            conversationId,
            previousTeamId,
            previousTeamName
          })

          // 更新對話狀態：清除團隊指派信息
          updateConversationStatus(conversationId, {
            status: 'active',
            assignedTeamId: undefined,
            assignedTeam: undefined
          })

          lastUpdateTime.value = new Date()
          frontendLogger.debug(`[ConversationsStore] Cleared team assignment for ${conversationId}`)
        } else {
          pollConversations()
        }
        break
      }

      case 'conversation_transferred': {
        // 對話轉移 - 處理跨團隊轉移的三種動作
        const action = data?.action as 'removed' | 'assigned' | 'team_changed' | undefined

        frontendLogger.debug('[ConversationsStore] Conversation transferred event', {
          conversationId,
          action,
          data
        })

        // DEBUG: 詳細記錄完整的 data 對象
        frontendLogger.debug('[DEBUG] Full event data:', JSON.stringify(data, null, 2))

        if (action === 'removed') {
          // 從當前團隊移除：對話被轉移到其他團隊
          // 安全檢查：只有當用戶屬於原團隊時才處理移除事件
          // FIX: Normalize at boundary - WebSocket JSON may send string IDs
          const fromTeamId = normalizeTeamId(data?.fromTeamId)
          const toTeamId = normalizeTeamId(data?.toTeamId)
          const authStore = useAuthStore()
          const userTeamIds = authStore.allowedTeamIds || []
          const isAdmin = authStore.currentAgent?.role === 'admin'

          // FIX: 檢查用戶是否也屬於目標團隊
          const userBelongsToTargetTeam = toTeamId !== undefined && userTeamIds.includes(toTeamId)

          if (userBelongsToTargetTeam && !isAdmin) {
            frontendLogger.debug(`[ConversationsStore] Ignoring removed event - user belongs to target team`, {
              conversationId,
              fromTeamId,
              toTeamId,
              userTeamIds
            })
            break // 忽略此事件，對話會通過 assigned 事件更新
          }

          // 檢查用戶是否屬於原團隊（管理員可以看到所有團隊的事件）
          const shouldProcessRemoval = isAdmin ||
            (fromTeamId !== undefined && userTeamIds.includes(fromTeamId))

          if (!shouldProcessRemoval) {
            frontendLogger.debug(`[ConversationsStore] Ignoring removed event - user not in source team`, {
              conversationId,
              fromTeamId,
              userTeamIds,
              isAdmin
            })
            break // 忽略此事件
          }

          // 從列表中移除該對話
          if (conversationId) {
            const index = conversations.value.findIndex(c => c.id === conversationId)
            if (index !== -1) {
              const removedConv = conversations.value[index]
              const previousTeamId = removedConv?.assignedTeamId
              conversations.value.splice(index, 1)
              conversationCache.invalidateConversation(conversationId)
              updateStatsFromConversations()
              lastUpdateTime.value = new Date()
              frontendLogger.debug(`[ConversationsStore] Conversation removed from list (transferred to another team)`, {
                conversationId,
                toTeamId: data?.toTeamId,
                toTeamName: data?.toTeamName,
                previousTeamId
              })
            }

            // FIX: 如果是當前查看的對話，設置 transferred 狀態給詳情頁顯示
            if (currentConversation.value?.id === conversationId) {
              const toTeamName = (data?.toTeamName as string) || '其他團隊'
              transferredConversation.value = {
                conversationId,
                toTeamName,
                transferredAt: nowISO()
              }
              frontendLogger.debug(`[ConversationsStore] Also updated currentConversation for ${conversationId} - marked as transferred`, {
                toTeamName,
                transferredAt: transferredConversation.value.transferredAt
              })
            }
          }
        } else if (action === 'assigned') {
          // 新團隊接收：對話被轉移到當前團隊
          // 安全檢查：只有當用戶屬於目標團隊時才處理指派事件
          // FIX: Normalize at boundary - WebSocket JSON may send string IDs
          const toTeamId = normalizeTeamId(data?.toTeamId)
          const authStore = useAuthStore()
          const userTeamIds = authStore.allowedTeamIds || []
          const isAdmin = authStore.currentAgent?.role === 'admin'

          // 檢查用戶是否屬於目標團隊（管理員可以看到所有團隊的事件）
          const shouldProcessAssignment = isAdmin ||
            (toTeamId !== undefined && userTeamIds.includes(toTeamId))

          if (!shouldProcessAssignment) {
            frontendLogger.debug(`[ConversationsStore] Ignoring assigned event - user not in target team`, {
              conversationId,
              toTeamId,
              userTeamIds,
              isAdmin
            })
            break // 忽略此事件
          }

          // Phase 3: 若用戶正在查看這個被轉入本團隊的對話，顯示「已轉入」提示橫幅。
          // 守衛：若該對話剛剛從本團隊「轉出」(transferredConversation)，不要再顯示轉入提示，避免矛盾。
          if (
            currentConversation.value?.id === conversationId &&
            transferredConversation.value?.conversationId !== conversationId
          ) {
            receivedConversation.value = {
              conversationId,
              fromTeamName: (data?.fromTeamName as string) || '其他團隊',
              receivedAt: nowISO()
            }
          }

          // 將對話添加到列表頂部
          const incomingConversation = data?.conversation as Record<string, unknown> | undefined
          if (conversationId && incomingConversation) {
            // LIFF 預通知：檢查傳入數據是否有 LIFF metadata
            const liffMetadata = incomingConversation?._liffMetadata as {
              isPending?: boolean
              lineUserId?: string
              assignmentId?: string
              scannedAt?: number
            } | undefined

            // LIFF Reconciliation：用 lineUserId 檢查是否有對應的 pending 對話
            const existingPendingIndex = liffMetadata?.lineUserId
              ? conversations.value.findIndex(c =>
                  (c as LiffConversation)._liffMetadata?.lineUserId === liffMetadata.lineUserId
                )
              : -1

            // 如果收到的是真實對話（非 pending-），需要替換現有的 pending 對話
            if (existingPendingIndex !== -1 && !conversationId.startsWith('pending-')) {
              // Reconciliation: 移除 pending，準備添加真實對話
              const removedPending = conversations.value[existingPendingIndex]
              conversations.value.splice(existingPendingIndex, 1)
              frontendLogger.debug(`[ConversationsStore] Reconciled pending → real conversation`, {
                pendingId: removedPending?.id,
                realConversationId: conversationId,
                lineUserId: `${liffMetadata?.lineUserId?.substring(0, 10)  }...`
              })
            }

            // 檢查是否已存在（避免重複添加）
            const existingIndex = conversations.value.findIndex(c => c.id === conversationId)
            if (existingIndex === -1) {
              // 如果是 pending 對話，檢查是否已有相同 lineUserId 的 pending（避免重複掃碼）
              if (liffMetadata?.isPending && liffMetadata?.lineUserId) {
                const duplicatePendingIndex = conversations.value.findIndex(c =>
                  (c as LiffConversation)._liffMetadata?.lineUserId === liffMetadata.lineUserId &&
                  (c as LiffConversation)._liffMetadata?.isPending === true
                )
                if (duplicatePendingIndex !== -1) {
                  frontendLogger.debug(`[ConversationsStore] Ignoring duplicate pending conversation`, {
                    conversationId,
                    lineUserId: `${liffMetadata.lineUserId.substring(0, 10)  }...`
                  })
                  break // 忽略重複的 pending 對話
                }
              }

              // 從傳入數據提取信息
              const customerName = (incomingConversation.customerName as string) || '未知客戶'
              const platform = (incomingConversation.platform as string) || 'line'
              const status = (incomingConversation.status as string) || 'active'
              const customerId = String(incomingConversation.customerId || conversationId)
              // LINE 身份資訊：轉指派事件現在會帶上真實的 platformUserId / avatarUrl。
              // 若 payload 缺少 platformUserId（LIFF pending / line-follow 流程），
              // 才回退到 customerId，避免覆蓋成內部數字 ID。
              const platformUserId = (incomingConversation.platformUserId as string) || customerId
              const avatarUrl = incomingConversation.avatarUrl as string | undefined
              // 暱稱與平台原名：標頭顯示平台名、暱稱編輯器以 customName 初始化
              const customName = typeof incomingConversation.customName === 'string'
                ? incomingConversation.customName
                : null
              const platformName = typeof incomingConversation.platformName === 'string'
                ? incomingConversation.platformName
                : null

              // 構建完整的 Conversation 對象
              // Note: Individual assignment (assignedAgentId) removed - only team assignment is supported now
              // FIX: Use already-normalized toTeamId from boundary
              const newConversation: Conversation = {
                id: conversationId,
                userId: customerId,
                platform: platform as Platform,
                status: status as ConversationStatus,
                assignedTeamId: toTeamId,
                assignedTeam: toTeamId ? {
                  id: toTeamId,
                  name: (data?.toTeamName as string) || `Team ${toTeamId}`,
                  description: null
                } : undefined,
                customer: {
                  id: customerId,
                  name: customerName,
                  platform: platform as Platform,
                  platformUserId,
                  avatarUrl,
                  customName,
                  platformName,
                  createdAt: Date.now()
                },
                lastMessage: incomingConversation.lastMessage as Conversation['lastMessage'],
                lastMessageAt: (incomingConversation.lastMessageAt as number) || Date.now(),
                unreadCount: (incomingConversation.unreadCount as number) || 0,
                createdAt: (incomingConversation.createdAt as number) || Date.now(),
                updatedAt: Date.now(),
                // 保留 LIFF metadata 用於 UI 顯示和 Reconciliation
                ...(liffMetadata && { _liffMetadata: liffMetadata } as Partial<LiffConversation>)
              }

              // 添加到列表頂部
              conversations.value.unshift(newConversation)
              conversationCache.setConversation(newConversation)
              updateStatsFromConversations()
              lastUpdateTime.value = new Date()

              // Log 區分 pending 和真實對話
              if (liffMetadata?.isPending) {
                frontendLogger.debug(`[ConversationsStore] Pending conversation added (LIFF pre-notification)`, {
                  conversationId,
                  teamId: data?.toTeamId,
                  customerName,
                  lineUserId: `${liffMetadata.lineUserId?.substring(0, 10)  }...`
                })
                // Schedule a follow-up API poll to reconcile this pending conversation.
                // updateConversationsIncrementally replaces the list with API data,
                // naturally removing pending conversations that don't exist in the DB.
                schedulePendingReconciliation()
              }

              // FIX: 同步更新 currentConversation（如果用戶正在查看這個對話）
              if (currentConversation.value && currentConversation.value.id === conversationId) {
                currentConversation.value = newConversation
                frontendLogger.debug(`[ConversationsStore] Also updated currentConversation from assigned event`, {
                  conversationId,
                  newTeamId: data?.toTeamId,
                  newTeamName: data?.toTeamName
                })
              }

              frontendLogger.debug(`[ConversationsStore] Conversation added to list (transferred from another team)`, {
                conversationId,
                fromTeamId: data?.fromTeamId,
                fromTeamName: data?.fromTeamName,
                newTeamId: data?.toTeamId
              })
            } else {
              // 已存在，更新團隊資訊
              // Note: Individual assignment (assignedAgentId) removed - only team assignment is supported now
              // FIX: Use already-normalized toTeamId from boundary
              updateConversationStatus(conversationId, {
                assignedTeamId: toTeamId,
                assignedTeam: toTeamId ? {
                  id: toTeamId,
                  name: (data?.toTeamName as string) || `Team ${toTeamId}`,
                  description: null
                } : undefined
              })

              lastUpdateTime.value = new Date()
              frontendLogger.debug(`[ConversationsStore] Conversation already exists, updated team info`, {
                conversationId
              })
            }
          } else {
            // 沒有完整數據，回退到輪詢
            frontendLogger.debug('[ConversationsStore] No conversation data in assigned event, polling')
            pollConversations()
          }
        } else if (action === 'team_changed') {
          // 團隊變更通知：對話房間內的用戶收到
          // Note: Individual assignment (assignedAgentId) removed - only team assignment is supported now
          // FIX: Normalize at boundary - WebSocket JSON may send string IDs
          if (conversationId) {
            const toTeamId = normalizeTeamId(data?.toTeamId)
            const toTeamName = (data?.toTeamName || data?.assignedTeamName) as string | undefined
            const newTeam = data?.newTeam as { id: unknown; name: string } | undefined
            const newTeamId = normalizeTeamId(newTeam?.id)
            const effectiveTeamId = toTeamId ?? newTeamId

            updateConversationStatus(conversationId, {
              assignedTeamId: effectiveTeamId,
              assignedTeam: effectiveTeamId ? {
                id: effectiveTeamId,
                name: toTeamName || newTeam?.name || `Team ${effectiveTeamId}`,
                description: null
              } : undefined
            })
            lastUpdateTime.value = new Date()
            frontendLogger.debug(`[ConversationsStore] Conversation team changed in chat window`, {
              conversationId,
              newTeamId: effectiveTeamId,
              newTeamName: toTeamName || newTeam?.name
            })
          }
        } else {
          // 沒有 action 字段（舊格式），回退到原有邏輯
          // Note: Individual assignment (assignedAgentId) removed - only team assignment is supported now
          // FIX: Normalize at boundary - WebSocket JSON may send string IDs
          if (conversationId) {
            const status = data?.status as string | undefined
            const assignedTeamId = normalizeTeamId(data?.assignedTeamId)
            const assignedTeamName = data?.assignedTeamName as string | undefined

            const updates: Partial<Pick<Conversation, 'status' | 'assignedTeamId' | 'assignedTeam'>> = {}
            if (status) { updates.status = status as Conversation['status'] }
            if (assignedTeamId !== undefined) {
              updates.assignedTeamId = assignedTeamId
              if (assignedTeamId) {
                updates.assignedTeam = {
                  id: assignedTeamId,
                  name: assignedTeamName || `Team ${assignedTeamId}`,
                  description: null
                }
              } else {
                updates.assignedTeam = undefined
              }
            }

            if (Object.keys(updates).length > 0) {
              updateConversationStatus(conversationId, updates)
              lastUpdateTime.value = new Date()
              frontendLogger.debug(`[ConversationsStore] Legacy transfer update for ${conversationId}`)
            } else {
              pollConversations()
            }
          } else {
            pollConversations()
          }
        }
        break
      }

      case 'conversations_update': {
        // 批量更新，使用輪詢獲取完整數據
        frontendLogger.debug('[ConversationsStore] Batch update, using polling')
        lastUpdateTime.value = new Date()
        pollConversations()
        break
      }

      case 'message_updated':
      case 'message_deleted': {
        // 訊息更新/刪除，觸發輪詢以同步最新狀態
        lastUpdateTime.value = new Date()
        pollConversations()
        break
      }

      case 'customer_profile_updated': {
        // Bug #3 fix: update cached customer data when profile changes on backend
        const profileData = data as {
          customerId?: number
          changes?: { displayName?: string; avatarUrl?: string | null }
          conversationIds?: string[]
        } | undefined

        if (profileData?.changes && profileData?.conversationIds) {
          const { changes, conversationIds: affectedIds } = profileData
          // displayName 是平台原名：一律更新 platformName，但只有在沒有暱稱時才改顯示名稱
          const applyProfile = (customer: NonNullable<Conversation['customer']>) => {
            if (changes.displayName !== undefined) {
              customer.platformName = changes.displayName
              if (!customer.customName) {
                customer.name = changes.displayName
              }
            }
            if (changes.avatarUrl !== undefined) {
              customer.avatarUrl = changes.avatarUrl ?? undefined
            }
          }

          for (const convId of affectedIds) {
            const convIndex = conversations.value.findIndex(c => c.id === convId)
            if (convIndex !== -1) {
              const conv = conversations.value[convIndex]
              // Update the customer fields on the conversation object
              if (conv?.customer) {
                applyProfile(conv.customer)
              }
              // Also update currentConversation if it's the one being viewed
              if (currentConversation.value?.id === convId && currentConversation.value.customer) {
                applyProfile(currentConversation.value.customer)
              }
            }
          }

          // Invalidate conversation list cache so next fetch gets fresh data
          conversationCache.invalidateConversation(conversationId || affectedIds[0] || '')
          lastUpdateTime.value = new Date()
          frontendLogger.debug('[ConversationsStore] Customer profile updated', {
            customerId: profileData.customerId,
            changedFields: Object.keys(profileData.changes),
            affectedConversations: affectedIds.length,
          })
        }
        break
      }

      case 'customer_updated': {
        const payload = data as CustomerUpdatedPayload | undefined
        if (payload && payload.customerId !== undefined && payload.customerId !== null) {
          applyCustomerUpdate(conversations.value, currentConversation.value, payload)
          // 避免快取回傳舊名稱
          conversationCache.invalidateAll()
          lastUpdateTime.value = new Date()
        }
        break
      }

      default:
        console.warn('[ConversationsStore] Unhandled message type:', message.type)
    }
  }

  /**
   * A reopen restores unread_floor_at, so messages this agent never read count again, but close set the
   * badge to 0 and no status payload carries a per-agent count. Re-read it from the detail endpoint.
   *
   * The response is dropped if any local unread write (mark read/unread, a WebSocket increment, a status
   * patch) or a newer refresh happened while the GET was in flight: the server count it carries is older
   * than the value now on screen.
   */
  const refreshUnreadCount = async (conversationId: string): Promise<void> => {
    const generation = bumpUnreadGeneration(conversationId)
    try {
      const response = await conversationApi.getConversation(conversationId)
      if (getUnreadGeneration(conversationId) !== generation) { return }
      if (response.success && response.data && response.data.status !== 'closed') {
        updateConversationStatus(conversationId, { unreadCount: response.data.unreadCount ?? 0 })
        updateStatsFromConversations()
      }
    } catch (err) {
      frontendLogger.warn(`[ConversationsStore] Unread refresh after reopen failed for ${conversationId}`, err)
    }
  }

  return { handleRealtimeUpdate, pollConversations, refreshUnreadCount }
}
