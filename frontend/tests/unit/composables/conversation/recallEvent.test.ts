/**
 * B2: a recall made elsewhere arrives as message_updated and must blank the bubble here.
 */
import { describe, it, expect, vi } from 'vitest'
import { useWebSocketIntegration } from '@/composables/conversation/useWebSocketIntegration'
import type { ConversationState } from '@/composables/conversation/useConversationState'
import type { MessageHandlers } from '@/composables/conversation/useMessageHandlers'

let onMessage: (_m: unknown) => void

vi.mock('@/services/customerWebSocketManager', () => ({
  createCustomerRealtimeConnection: async () => ({
    type: 'websocket',
    onMessage: (cb: (_m: unknown) => void) => { onMessage = cb },
    onStateChange: vi.fn(),
    onError: vi.fn(),
    connect: vi.fn()
  })
}))

describe('recall from another viewer', () => {
  it('marks the message recalled', async () => {
    const markMessageRecalled = vi.fn()
    const state = { markMessageRecalled } as unknown as ConversationState
    await useWebSocketIntegration('conv-1', state, {} as MessageHandlers).initialize()

    onMessage({ type: 'message_updated', data: { messageId: 'msg-1', isRecalled: true, recalledAt: 't' } })

    expect(markMessageRecalled).toHaveBeenCalledWith('msg-1', 't')
  })
})
