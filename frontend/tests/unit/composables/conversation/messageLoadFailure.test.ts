/**
 * F3/E9: a failed history load is an error with a retry, never an empty conversation.
 */
import { describe, it, expect, vi } from 'vitest'
import { useConversationState } from '@/composables/conversation/useConversationState'

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }))

vi.mock('@/api/authenticatedFetch', () => ({
  authenticatedFetch: mocks.fetch,
  buildAuthenticatedHeaders: () => new globalThis.Headers()
}))
vi.mock('@/stores/conversations', () => ({
  useConversationsStore: () => ({ currentConversation: null, fetchConversation: vi.fn() })
}))

const answer = (body: unknown) => mocks.fetch.mockResolvedValueOnce({ json: async () => body })

describe('message history load failure', () => {
  it('flags the failure instead of confirming an empty thread, then recovers', async () => {
    const state = useConversationState('conv-1')

    answer({ success: false, error: 'Permission denied' })
    await state.loadConversation()
    expect(state.httpMessages.loadFailed.value).toBe(true)
    expect(state.hasLoadedInitially.value).toBe(false)

    answer({ success: false })
    await expect(state.refreshMessages()).rejects.toThrow()

    answer({ success: true, messages: [], hasMore: false })
    await state.loadConversation()
    expect(state.httpMessages.loadFailed.value).toBe(false)
    expect(state.hasLoadedInitially.value).toBe(true)
  })
})
