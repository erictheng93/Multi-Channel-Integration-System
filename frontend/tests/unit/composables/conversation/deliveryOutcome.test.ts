/**
 * B1/E1: a reply the platform rejected (or only partly took) must not read as sent.
 */
import { describe, it, expect, vi } from 'vitest'
import { ref } from 'vue'
import { useMessageHandlers } from '@/composables/conversation/useMessageHandlers'
import { useConversationState, type ConversationState } from '@/composables/conversation/useConversationState'
import type { Message } from '@/types'

const mocks = vi.hoisted(() => ({ list: [] as unknown[] }))

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ showSuccess: vi.fn(), showError: vi.fn() })
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ currentAgent: { id: 'agent-1' } }) }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => ({ currentConversation: null }) }))
vi.mock('@/composables/useCustomerMessages', () => ({
  useCustomerMessages: () => ({
    messages: ref(mocks.list),
    loading: ref(false),
    hasMore: ref(false)
  })
}))

const bubble = (id: string): Message => ({
  id, conversationId: 'conv-1', senderId: 'agent-1', senderType: 'agent', content: 'hi',
  messageType: 'text', platform: 'line', timestamp: 1, createdAt: 1,
  status: 'pending', deliveryStatus: 'pending'
})

describe('delivery outcome of a sent reply', () => {
  it.each(['failed', 'partial', 'pending'])('keeps a %s answer instead of calling it sent', (outcome) => {
    const list = [bubble('temp-1')]
    const state = { httpMessages: { messages: ref(list) } } as unknown as ConversationState
    useMessageHandlers('conv-1', state).handleMessageConfirmed({
      tempId: 'temp-1', realId: 'msg-1', deliveryStatus: outcome
    })
    expect(list[0].status).toBe(outcome)
    expect(list[0].deliveryStatus).toBe(outcome)
  })

  it('does not overwrite a failure already reported on the real message', () => {
    const list = [bubble('temp-1'), { ...bubble('msg-1'), deliveryStatus: 'failed' as const }]
    const state = { httpMessages: { messages: ref(list) } } as unknown as ConversationState
    useMessageHandlers('conv-1', state).handleMessageConfirmed({
      tempId: 'temp-1', realId: 'msg-1', deliveryStatus: 'pending'
    })
    expect(list.map(m => m.status)).toEqual(['failed'])
  })

  it('lets a later message_updated replace the local status (recall window)', () => {
    mocks.list = [{ ...bubble('msg-1'), status: 'buffered', deliveryStatus: 'buffered' }]
    const state = useConversationState('conv-1')
    state.updateMessageStatus('msg-1', { deliveryStatus: 'failed' })
    expect((mocks.list[0] as Message).status).toBe('failed')
  })
})
