/**
 * E2: the server replays nothing, so every reconnect must fetch what was missed,
 * without throwing away unsent bubbles or history already on screen.
 */
import { describe, it, expect, vi } from 'vitest'
import { useWebSocketIntegration } from '@/composables/conversation/useWebSocketIntegration'
import { useCustomerMessages } from '@/composables/useCustomerMessages'
import type { ConversationState } from '@/composables/conversation/useConversationState'
import type { MessageHandlers } from '@/composables/conversation/useMessageHandlers'
import type { ConnectionState } from '@/services/customerWebSocketManager'
import type { Message } from '@/types'

const mocks = vi.hoisted(() => ({
  onStateChange: undefined as undefined | ((_s: string) => void),
  fetch: vi.fn()
}))

vi.mock('@/services/customerWebSocketManager', () => ({
  createCustomerRealtimeConnection: async () => ({
    type: 'websocket',
    onMessage: vi.fn(),
    onError: vi.fn(),
    onStateChange: (cb: (_s: string) => void) => { mocks.onStateChange = cb },
    connect: vi.fn(),
    disconnect: vi.fn()
  })
}))
vi.mock('@/api/authenticatedFetch', () => ({
  authenticatedFetch: mocks.fetch,
  buildAuthenticatedHeaders: () => new globalThis.Headers()
}))

describe('reconnect catch-up', () => {
  it('refreshes on each connect after the first, via the states the manager really emits', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    const state = {
      messages: { value: [{ id: 'm1' }] },
      setUnifiedConnected: vi.fn(),
      refreshMessagesAfterReconnection: refresh
    } as unknown as ConversationState
    await useWebSocketIntegration('conv-1', state, {} as MessageHandlers).initialize()
    const emit = (...states: ConnectionState[]) => states.forEach(s => mocks.onStateChange!(s))

    emit('connecting', 'connected')
    expect(refresh).not.toHaveBeenCalled()
    emit('disconnected', 'reconnecting', 'connecting', 'connected')
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('merges the newest page with older history and unsent bubbles', async () => {
    const at = (id: string, minute: number) =>
      ({ id, createdAt: `2026-01-01T00:0${minute}:00Z` }) as unknown as Message
    const respond = (messages: Message[], hasMore: boolean) =>
      mocks.fetch.mockResolvedValueOnce({ json: async () => ({ success: true, messages, hasMore }) })
    const api = useCustomerMessages('conv-1')

    respond([at('old', 1), at('a', 2)], false)
    await api.fetchMessages()
    api.addMessage(at('temp-1', 3))
    respond([at('a', 2), at('b', 4)], true)
    await api.fetchMessages()

    expect(api.messages.value.map(m => m.id)).toEqual(['old', 'a', 'temp-1', 'b'])
    expect(api.hasMore.value).toBe(false)
  })
})
