/**
 * The server stored and delivered a reply but the HTTP response was lost: the bubble must be
 * confirmed (by echo, history or a check on retry), never sent to the customer a second time.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { useCustomerMessages } from '@/composables/useCustomerMessages'
import { useMessageHandlers } from '@/composables/conversation/useMessageHandlers'
import { useWebSocketIntegration } from '@/composables/conversation/useWebSocketIntegration'
import type { ConversationState } from '@/composables/conversation/useConversationState'
import type { Message } from '@/types'

const mocks = vi.hoisted(() => ({
  onMessage: undefined as undefined | ((_m: unknown) => void),
  fetch: vi.fn(),
  showError: vi.fn()
}))

vi.mock('@/services/customerWebSocketManager', () => ({
  createCustomerRealtimeConnection: async () => ({
    type: 'websocket',
    onMessage: (cb: (_m: unknown) => void) => { mocks.onMessage = cb },
    onError: vi.fn(),
    onStateChange: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn()
  })
}))
vi.mock('@/api/authenticatedFetch', () => ({
  authenticatedFetch: mocks.fetch,
  buildAuthenticatedHeaders: () => new globalThis.Headers()
}))
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ showSuccess: vi.fn(), showError: mocks.showError })
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ currentAgent: { id: 'agent-1' } }) }))

const CORRELATION = 'corr-1-abc'
const stored = (over: Record<string, unknown> = {}) => ({
  id: 'msg-1', content: 'hi', senderType: 'agent', createdAt: new Date().toISOString(),
  deliveryStatus: 'sent', metadata: JSON.stringify({ correlationId: CORRELATION }), ...over
}) as unknown as Message
const reply = (body: unknown) => ({ json: async () => body })
const page = (...messages: Message[]) => reply({ success: true, messages, hasMore: false })

const IMAGE = { name: 'a.png', size: 1, blobUrl: 'blob:a', isImage: true, fileType: 'image', typeColor: '' }

async function setup(attachments = [IMAGE]) {
  const api = useCustomerMessages('conv-1')
  const state = {
    httpMessages: api,
    addMessage: api.addMessage,
    conversation: ref(undefined),
    setUnifiedConnected: vi.fn()
  } as unknown as ConversationState
  const handlers = useMessageHandlers('conv-1', state)
  await useWebSocketIntegration('conv-1', state, handlers).initialize()
  handlers.handleMessagePending({
    tempId: 'temp-1', correlationId: CORRELATION, content: 'hi', status: 'sending',
    attachments
  })
  const fail = () => handlers.handleMessageFailed({ tempId: 'temp-1', error: 'network' })
  const echo = () => mocks.onMessage!({
    type: 'new_message',
    message: stored({ deliveryStatus: 'pending', correlationId: CORRELATION })
  })
  const bubbles = () => api.messages.value.map(m => [m.id, m.deliveryStatus])
  return { api, handlers, fail, echo, bubbles }
}

describe('a send whose response is lost', () => {
  beforeEach(() => {
    mocks.fetch.mockReset()
    mocks.showError.mockReset()
    vi.mocked(URL.revokeObjectURL).mockClear()
  })

  it('is confirmed by the echo that arrives after the failure', async () => {
    const { fail, echo, bubbles } = await setup()

    fail()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    echo()

    expect(bubbles()).toEqual([['msg-1', 'pending']])
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:a')
  })

  it('stays confirmed when the echo comes first, and a late success adds no duplicate', async () => {
    const { handlers, fail, echo, bubbles, api } = await setup()

    echo()
    fail()
    expect(bubbles()).toEqual([['msg-1', 'pending']])
    handlers.handleMessageConfirmed({
      tempId: 'temp-1', realId: 'msg-1', correlationId: CORRELATION, deliveryStatus: 'sent',
      file_attachments: [{ id: 'f1' } as never]
    })

    expect(bubbles()).toEqual([['msg-1', 'sent']])
    expect(api.messages.value[0]?.file_attachments).toHaveLength(1)
  })

  it('is matched by the history refresh instead of being shown twice', async () => {
    const { fail, bubbles, api } = await setup()
    fail()
    mocks.fetch.mockResolvedValueOnce(page(stored()))

    await api.fetchMessages()

    expect(bubbles()).toEqual([['msg-1', 'sent']])
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:a')
  })

  it('is confirmed, not resent, when retry finds it in the history', async () => {
    const { handlers, fail, bubbles } = await setup([])
    fail()
    mocks.fetch.mockResolvedValueOnce(page(stored()))

    await handlers.retryFailedMessage('temp-1')

    expect(bubbles()).toEqual([['msg-1', 'sent']])
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })

  it('is not resent when the check itself fails, and says so', async () => {
    const { handlers, fail, bubbles } = await setup([])
    fail()
    mocks.fetch.mockRejectedValueOnce(new Error('offline'))

    await handlers.retryFailedMessage('temp-1')

    expect(bubbles()).toEqual([['temp-1', 'failed']])
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.fetch.mock.calls[0]![1].method).toBeUndefined() // the check, never a POST
    expect(mocks.showError).toHaveBeenCalled()
  })

  it('retries with an id the server stores, and the bubble remembers it', async () => {
    const { handlers, api } = await setup([])
    handlers.handleMessageFailed({ tempId: 'temp-1', error: 'network' })
    const meta = api.messages.value[0]?.metadata as unknown as Record<string, unknown>
    mocks.fetch.mockResolvedValueOnce(page()).mockRejectedValueOnce(new Error('lost'))

    await handlers.retryFailedMessage('temp-1')

    const sent = JSON.parse(mocks.fetch.mock.calls[1]![1].body as string)
    // the pattern in CustomerMessageDO
    expect(sent.correlationId).toMatch(/^corr-\d+-[a-z0-9]+$/)
    expect(sent.correlationId).not.toBe(CORRELATION)
    expect(meta.correlationId).toBe(sent.correlationId)
  })

  it('does not merge a same-text message carrying another correlation id', async () => {
    const { api } = await setup()

    api.addMessage(stored({ id: 'other', metadata: JSON.stringify({ correlationId: 'corr-2-zzz' }) }))

    expect(api.messages.value.map(m => m.id)).toContain('temp-1')
    expect(api.messages.value).toHaveLength(2)
  })
})
