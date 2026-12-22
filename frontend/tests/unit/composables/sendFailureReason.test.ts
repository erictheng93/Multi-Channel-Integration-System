/**
 * E10: the server's reason for a rejected send reaches the agent.
 */
import { describe, it, expect, vi } from 'vitest'
import { useMessageSending } from '@/composables/message-input/useMessageSending'

vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ currentAgent: { id: 'agent-1' } }) }))
vi.mock('@/api/authenticatedFetch', () => ({
  authenticatedFetch: async () => ({ json: async () => ({ success: false, error: 'Session ID is required' }) })
}))

describe('useMessageSending failure reason', () => {
  it('passes a string error from the server through', async () => {
    const emit = vi.fn()
    const { executeSend } = useMessageSending({ conversationId: () => 'conv-1', uploadAttachment: vi.fn(), emit })

    await expect(executeSend('hi', [])).rejects.toThrow('Session ID is required')
    expect(emit).toHaveBeenCalledWith('message-failed', expect.objectContaining({ error: 'Session ID is required' }))
  })
})
