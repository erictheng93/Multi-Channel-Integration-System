/**
 * The agent sends and opens another conversation before the answer arrives. The view, its composer and
 * their events are gone by then: the failure must still be announced and the reply kept for a retry.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { useCustomerMessages } from '@/composables/useCustomerMessages'
import { useMessageHandlers } from '@/composables/conversation/useMessageHandlers'
import { useMessageSending } from '@/composables/message-input/useMessageSending'
import type { ConversationState } from '@/composables/conversation/useConversationState'
import type { MessageInputAttachment } from '@/types/message-input'

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), showError: vi.fn(), agent: { id: 'agent-1' } }))
vi.mock('@/api/authenticatedFetch', () => ({
  authenticatedFetch: mocks.fetch,
  buildAuthenticatedHeaders: () => new globalThis.Headers()
}))
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ showSuccess: vi.fn(), showError: mocks.showError })
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ currentAgent: mocks.agent }) }))

let conversationId = ''
let count = 0
const json = (body: unknown) => ({ json: async () => body })
const FILE = {
  name: 'a.png', size: 1, file: new File(['a'], 'a.png'), blobUrl: 'blob:a', isImage: true, fileType: 'image', typeColor: ''
} as MessageInputAttachment

/** One visit to the conversation page. */
function openView() {
  const scope = effectScope()
  return scope.run(() => {
    const api = useCustomerMessages(conversationId)
    const state = {
      httpMessages: api, addMessage: api.addMessage, messages: api.messages,
      conversation: ref({ platform: 'line', customer: { name: '王小明' } })
    } as unknown as ConversationState
    const handlers = useMessageHandlers(conversationId, state)
    const on = {
      'message-pending': handlers.handleMessagePending,
      'message-confirmed': handlers.handleMessageConfirmed,
      'message-failed': handlers.handleMessageFailed
    } as Record<string, (_d: never) => void>
    let mounted = true
    const { executeSend } = useMessageSending({
      conversationId: () => conversationId,
      uploadAttachment: async () => ({ success: true, data: { attachmentId: 'f1', filename: 'a.png', url: '' } }),
      // Vue drops what an unmounted component emits
      emit: ((event: string, data: never) => { if (mounted) {on[event]?.(data)} }) as never
    })
    const bubbles = () => api.messages.value.map(m => [m.content, m.deliveryStatus])
    const leave = () => { mounted = false; scope.stop() }
    return { api, handlers, executeSend, bubbles, leave }
  })!
}

async function sendAndLeave(attachments: MessageInputAttachment[] = []) {
  let answer!: (_body: unknown) => void
  mocks.fetch.mockReturnValueOnce(new Promise(resolve => { answer = body => resolve(json(body)) }))
  const view = openView()
  const sent = view.executeSend('您好', attachments).catch(() => undefined)
  await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalled())
  view.leave()
  return async (body: unknown) => { answer(body); await sent }
}

describe('a send whose answer arrives after the agent left the conversation', () => {
  beforeEach(() => {
    conversationId = `conv-${++count}`
    mocks.agent.id = 'agent-1'
    mocks.fetch.mockReset()
    mocks.showError.mockReset()
    vi.mocked(URL.revokeObjectURL).mockClear()
  })

  it('announces the failure with the customer, and keeps the reply and its files for a retry', async () => {
    const answer = await sendAndLeave([FILE])
    await answer({ success: false, error: '平台拒絕' })

    expect(mocks.showError).toHaveBeenCalledTimes(1)
    expect(mocks.showError.mock.calls[0]![0]).toContain('王小明')
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()

    const back = openView()
    back.handlers.restoreUnsentMessages()
    expect(back.bubbles()).toEqual([['您好', 'failed']])
    expect((back.api.messages.value[0]!.metadata as Record<string, unknown>).retryAttachments).toHaveLength(1)
  })

  it('updates the bubble in the view the agent came back to', async () => {
    const answer = await sendAndLeave()
    const back = openView()
    back.handlers.restoreUnsentMessages()
    expect(back.bubbles()).toEqual([['您好', 'pending']])

    await answer({ success: true, message: { id: 'msg-1', deliveryStatus: 'sent' } })

    expect(back.api.messages.value.map(m => [m.id, m.deliveryStatus])).toEqual([['msg-1', 'sent']])
    expect(mocks.showError).not.toHaveBeenCalled()
  })

  it('does not show a stored reply twice when only the answer was lost', async () => {
    const answer = await sendAndLeave()
    const { correlationId } = JSON.parse(mocks.fetch.mock.calls[0]![1].body)
    await answer({ success: false })
    mocks.fetch.mockResolvedValueOnce(json({
      success: true, hasMore: false,
      messages: [{
        id: 'msg-1', content: '您好', senderType: 'agent', deliveryStatus: 'sent',
        createdAt: new Date().toISOString(), metadata: JSON.stringify({ correlationId })
      }]
    }))

    const back = openView()
    await back.api.fetchMessages()
    back.handlers.restoreUnsentMessages()

    expect(back.bubbles()).toEqual([['您好', 'sent']])
  })

  it('leaves nothing behind after a confirmed send, and shows nothing to another agent', async () => {
    await (await sendAndLeave())({ success: true, message: { id: 'msg-1', deliveryStatus: 'sent' } })
    const back = openView()
    back.handlers.restoreUnsentMessages()
    expect(back.bubbles()).toEqual([])

    mocks.fetch.mockReset()
    await (await sendAndLeave())({ success: false })
    mocks.agent.id = 'agent-2'
    const other = openView()
    other.handlers.restoreUnsentMessages()
    expect(other.bubbles()).toEqual([])
  })
})
