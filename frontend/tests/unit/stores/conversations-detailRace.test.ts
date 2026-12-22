/**
 * The detail page must never show one customer's header while the composer sends to another:
 * a late or failed conversation fetch may not leave a different conversation current.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useConversationsStore } from '@/stores/conversations'

const mockGet = vi.fn()

vi.mock('@/api/conversations', () => ({
  conversationApi: { getConversation: (...args: unknown[]) => mockGet(...args) }
}))
vi.mock('@/api/message', () => ({ messageApi: {} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ currentAgent: { id: 'agent-1' } }) }))
vi.mock('@/stores/websocket', () => ({ useWebSocketStore: () => ({ connectionState: 'disconnected' }) }))

const ok = (id: string) => ({ success: true, data: { id } })

describe('conversations store: fetchConversation ordering', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mockGet.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  it('ignores the response of a superseded conversation', async () => {
    let resolveA: (_value: unknown) => void = () => undefined
    mockGet.mockReturnValueOnce(new Promise(resolve => { resolveA = resolve }))
    mockGet.mockResolvedValueOnce(ok('b'))
    const store = useConversationsStore()

    const first = store.fetchConversation('a')
    await store.fetchConversation('b')
    resolveA(ok('a'))
    await first

    expect(store.currentConversation?.id).toBe('b')
  })

  it('does not keep the previous conversation while the next loads or after it fails', async () => {
    mockGet.mockResolvedValueOnce(ok('a'))
    mockGet.mockRejectedValueOnce(new Error('network'))
    const store = useConversationsStore()
    await store.fetchConversation('a')

    const second = store.fetchConversation('b')
    expect(store.currentConversation).toBeNull()
    await second
    expect(store.currentConversation).toBeNull()
  })
})
