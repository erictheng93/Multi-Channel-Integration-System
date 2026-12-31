import { ref, type Ref } from 'vue'
import type { Conversation } from '@/types'
import { conversationApi } from '@/api/conversations'
import { CONVERSATION_STATUS } from '@/constants/conversation-status'
import { createLogger } from '@/utils/logger'

const frontendLogger = createLogger('assignmentActions')

export interface AssignmentActionsDeps {
  conversations: Ref<Conversation[]>
  currentConversation: Ref<Conversation | null>
  error: Ref<string | null>
  handleError: (_err: unknown, _defaultMessage: string) => void
}

/**
 * Shared optimistic assignment pattern.
 * Applies the guess to the list row and currentConversation, then merges only the fields the
 * assignment decides; on failure undoes only what still holds the guess.
 */
async function withOptimisticAssignment(
  deps: AssignmentActionsDeps,
  conversationId: string,
  optimisticUpdates: Partial<Conversation>,
  apiCall: () => Promise<{ success: boolean; data?: Conversation; error?: unknown }>,
  errorMessage: string
): Promise<boolean> {
  const { conversations, currentConversation, error, handleError } = deps

  // By id again after every await: the list reorders and is replaced while the request is in flight
  const apply = (change: (_row: Conversation) => Conversation) => {
    const index = conversations.value.findIndex(c => c.id === conversationId)
    const row = conversations.value[index]
    if (row) { conversations.value[index] = change(row) }
    if (currentConversation.value?.id === conversationId) {
      currentConversation.value = change(currentConversation.value)
    }
  }

  // A deep-linked conversation is not in the list
  const original = conversations.value.find(c => c.id === conversationId)
    ?? (currentConversation.value?.id === conversationId ? currentConversation.value : undefined)
  const previous = original ? { ...original } : undefined

  // The server never reopens a closed conversation on assign / unassign / transfer
  const guess = { ...optimisticUpdates }
  if (previous?.status === 'closed') { delete guess.status }

  apply(row => ({ ...row, ...guess }))
  error.value = null

  const rollback = () => {
    if (!previous) { return }
    apply(row => {
      // Someone else moved the assignment meanwhile: theirs is newer
      if ((row.assignedTeamId ?? undefined) !== guess.assignedTeamId) { return row }
      return {
        ...row,
        assignedTeamId: previous.assignedTeamId,
        assignedTeam: previous.assignedTeam,
        status: row.status === guess.status ? previous.status : row.status
      }
    })
  }

  try {
    const response = await apiCall()
    if (response.success) {
      // The response has no preview or unread count, so never replace the row with it
      const data = response.data
      if (data) {
        apply(row => ({
          ...row,
          status: data.status,
          assignedTeamId: data.assignedTeamId ?? undefined,
          assignedTeam: data.assignedTeam ?? undefined,
          updatedAt: data.updatedAt
        }))
      }
      return true
    }
    console.error(`[ConversationsStore] Assignment API call failed:`, response.error)
    rollback()
    handleError(response.error, errorMessage)
    return false
  } catch (err) {
    console.error(`[ConversationsStore] Assignment failed with exception:`, err)
    rollback()
    handleError(err, errorMessage)
    return false
  }
}

export function createAssignmentActions(deps: AssignmentActionsDeps) {
  const { handleError } = deps

  // Lives in the store: the assign panel unmounts as soon as it closes
  const pendingIds = ref(new Set<string>())
  const isAssignmentPending = (conversationId: string) => pendingIds.value.has(conversationId)
  const runExclusive = async (conversationId: string, run: () => Promise<boolean>): Promise<boolean> => {
    if (isAssignmentPending(conversationId)) { return false }
    pendingIds.value.add(conversationId)
    try {
      return await run()
    } finally {
      pendingIds.value.delete(conversationId)
    }
  }

  /**
   * @deprecated Individual assignment is no longer supported. Use assignConversationToTeam instead.
   */
  const assignConversation = async (_conversationId: string, _agentId: string) => {
    console.error('[ConversationsStore] Individual assignment (assignConversation) is deprecated. Use assignConversationToTeam instead.')
    handleError(new Error('Individual assignment is no longer supported'), '請使用團隊指派功能')
    return false
  }

  // 指派對話給團隊（僅管理員）
  const assignConversationToTeam = async (conversationId: string, teamId: number, teamName?: string) => {
    if (!conversationId || !teamId) { return false }

    frontendLogger.debug(`[ConversationsStore] Assigning conversation ${conversationId} to team ${teamId} (${teamName || 'Unknown'})`)

    return runExclusive(conversationId, () => withOptimisticAssignment(
      deps,
      conversationId,
      {
        status: CONVERSATION_STATUS.ASSIGNED,
        assignedTeamId: teamId,
        assignedTeam: teamName ? { id: teamId, name: teamName, description: null } : undefined
      },
      () => conversationApi.assignConversation(conversationId, { teamId }),
      '團隊指派失敗'
    ))
  }

  // 取消指派對話（僅管理員）
  const unassignConversation = async (conversationId: string, reason?: string) => {
    if (!conversationId) { return false }

    frontendLogger.debug(`[ConversationsStore] Unassigning conversation ${conversationId}`, reason ? `(reason: ${reason})` : '')

    return runExclusive(conversationId, () => withOptimisticAssignment(
      deps,
      conversationId,
      {
        status: CONVERSATION_STATUS.ACTIVE,
        assignedTeamId: undefined,
        assignedTeam: undefined
      },
      () => conversationApi.unassignConversation(conversationId, reason),
      '取消指派失敗'
    ))
  }

  // 轉移對話到另一個團隊
  const transferConversationToTeam = async (
    conversationId: string,
    fromTeamId: number | undefined,
    toTeamId: number,
    toTeamName?: string,
    reason?: string
  ) => {
    if (!conversationId || !toTeamId) { return false }

    frontendLogger.debug(`[ConversationsStore] Transferring conversation ${conversationId} from team ${fromTeamId} to team ${toTeamId} (${toTeamName || 'Unknown'})`)

    return runExclusive(conversationId, () => withOptimisticAssignment(
      deps,
      conversationId,
      {
        status: CONVERSATION_STATUS.ACTIVE,
        assignedTeamId: toTeamId,
        assignedTeam: {
          id: toTeamId,
          name: toTeamName || `Team ${toTeamId}`,
          description: null
        }
      },
      () => conversationApi.transferConversation(conversationId, { fromTeamId, toTeamId, reason }),
      '轉移對話失敗'
    ))
  }

  return {
    isAssignmentPending,
    assignConversation,
    assignConversationToTeam,
    unassignConversation,
    transferConversationToTeam
  }
}
