/**
 * E11: a successful retry turns the failed bubble into the new message, once.
 */
import { describe, it, expect, vi } from 'vitest'
import { ref } from 'vue'
import { useMessageHandlers } from '@/composables/conversation/useMessageHandlers'
import type { ConversationState } from '@/composables/conversation/useConversationState'
import type { Message } from '@/types'

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ showSuccess: vi.fn(), showError: vi.fn() })
}))
vi.mock('@/composables/useFileUpload', () => ({ useFileUpload: () => ({}) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({}) }))

const failed = (over: Partial<Message> = {}) => ({
  id: 'temp-1', content: 'hi', messageType: 'text', deliveryStatus: 'failed', metadata: {}, ...over
}) as unknown as Message

function setup(message: Message) {
  const list = [message]
  const send = vi.fn()
  const state = {
    httpMessages: { messages: ref(list), sendMessageWithAttachments: send },
    refreshMessagesAfterReconnection: vi.fn(async () => {})
  } as unknown as ConversationState
  return { list, send, handlers: useMessageHandlers('conv-1', state) }
}

describe('retry of a failed message', () => {
  it('swaps in the stored message, keeps its countdown and ignores its echo', async () => {
    const { list, send, handlers } = setup(failed())
    let echoRecognised = false
    send.mockImplementation(async (_content, _ids, options) => {
      echoRecognised = handlers.isSentMessage('msg-2', options.correlationId)
      return { success: true, message: { id: 'msg-2', deliveryStatus: 'buffered', recallDeadline: 'later' } }
    })

    await handlers.retryFailedMessage('temp-1')

    expect(echoRecognised).toBe(true)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: 'msg-2', status: 'buffered', recallDeadline: 'later' })
  })

  it('does not call a retry that failed again sent', async () => {
    const { list, send, handlers } = setup(failed({ id: 'msg-1', metadata: '{"error":"x"}' as never }))
    send.mockResolvedValue({ success: true, message: { id: 'msg-2', deliveryStatus: 'failed' } })

    await handlers.retryFailedMessage('msg-1')

    expect(list[0]).toMatchObject({ id: 'msg-2', status: 'failed' })
  })

  it('names the stored message it replaces, and not a bubble the server never saw', async () => {
    const stored = setup(failed({ id: 'msg-1' }))
    stored.send.mockResolvedValue({ success: false })
    await stored.handlers.retryFailedMessage('msg-1')
    expect(stored.send.mock.calls[0]?.[2]).toMatchObject({ replacesMessageId: 'msg-1' })

    const unsent = setup(failed())
    unsent.send.mockResolvedValue({ success: false })
    await unsent.handlers.retryFailedMessage('temp-1')
    expect(unsent.send.mock.calls[0]?.[2].replacesMessageId).toBeUndefined()
  })

  it('marks the bubble retried when the server refuses a second retry', async () => {
    const { list, send, handlers } = setup(failed({ id: 'msg-1', metadata: '{"error":"x"}' as never }))
    send.mockResolvedValue({ success: false, code: 'MESSAGE_NOT_RETRYABLE' })

    await handlers.retryFailedMessage('msg-1')

    expect(list[0]).toMatchObject({ deliveryStatus: 'failed', metadata: { retriedBy: true } })
  })

  it('refuses to resend an attachment message without its files', async () => {
    const { send, handlers } = setup(failed({ id: 'msg-1', messageType: 'file', status: 'failed' }))

    await handlers.retryFailedMessage('msg-1')

    expect(send).not.toHaveBeenCalled()
  })
})
