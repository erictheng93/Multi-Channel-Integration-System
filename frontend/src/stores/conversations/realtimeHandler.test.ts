import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import type { Conversation, ConversationFilters } from '@/types'
import type { WebSocketMessage } from '@/services/websocketClient'

const listMock = vi.hoisted(() => vi.fn())
vi.mock('@/api/conversations', () => ({ conversationApi: { list: listMock } }))
vi.mock('@/services/cacheManager', () => ({
  conversationCache: { setConversation: vi.fn(), invalidateConversation: vi.fn() }
}))
vi.mock('../auth', () => ({ useAuthStore: () => ({ allowedTeamIds: [2], currentAgent: { role: 'agent' } }) }))

import { createRealtimeHandler, type RealtimeHandlerDeps } from './realtimeHandler'
import { createListWindow } from './listMerge'

const makeDeps = () => {
  const activeFilters = ref<ConversationFilters>({ scope: 'all' } as ConversationFilters)
  const loadError = ref<string | null>(null)
  const updateIncremental = vi.fn()
  const conversations = ref<Conversation[]>([])
  const deps = {
    conversations,
    listWindow: createListWindow({
      conversations,
      pagination: ref({ page: 1, pageSize: 20, total: 0, totalPages: 0 }),
      replaceRows: updateIncremental,
      getUserId: () => 'agent-1'
    }),
    currentConversation: ref(null),
    transferredConversation: ref(null),
    receivedConversation: ref(null),
    lastUpdateTime: ref(null),
    activeFilters,
    error: ref<string | null>(null),
    loadError,
    updateConversationFromWebSocketMessage: vi.fn(),
    updateConversationStatus: vi.fn(),
    updateStatsFromConversations: vi.fn()
  } as unknown as RealtimeHandlerDeps
  return { deps, activeFilters, loadError, updateIncremental }
}

describe('pollConversations stale-result guard', () => {
  beforeEach(() => listMock.mockReset())

  it('keeps loadError set when a stale poll resolves after the filters changed', async () => {
    const { deps, activeFilters, loadError, updateIncremental } = makeDeps()
    const handler = createRealtimeHandler(deps)
    let resolvePoll!: (_v: unknown) => void
    listMock.mockReturnValueOnce(new Promise(r => { resolvePoll = r }))

    const poll = handler.pollConversations()
    // New scope starts; its foreground fetch fails.
    activeFilters.value = { scope: 'closed' } as ConversationFilters
    loadError.value = '載入對話失敗'

    resolvePoll({ success: true, data: { items: [] } })
    await poll

    expect(loadError.value).toBe('載入對話失敗')
    expect(updateIncremental).not.toHaveBeenCalled()
  })

  it('clears loadError when the poll succeeds with unchanged filters', async () => {
    const { deps, loadError, updateIncremental } = makeDeps()
    const handler = createRealtimeHandler(deps)
    loadError.value = '載入對話失敗'
    listMock.mockResolvedValueOnce({ success: true, data: { items: [] } })

    await handler.pollConversations()

    expect(loadError.value).toBeNull()
    expect(updateIncremental).toHaveBeenCalled()
  })
})

describe('conversation_transferred (assigned)', () => {
  const transferMessage = (customName: string | null) => ({
    type: 'conversation_transferred',
    conversationId: 'conv-1',
    data: {
      action: 'assigned',
      conversationId: 'conv-1',
      toTeamId: 2,
      toTeamName: 'Team B',
      conversation: {
        id: 'conv-1', customerId: 9, customerName: customName ?? 'LINE Name',
        customName, platformName: 'LINE Name', platform: 'line', status: 'active'
      }
    }
  }) as unknown as WebSocketMessage

  it('keeps the nickname and platform name on the received conversation', () => {
    const { deps } = makeDeps()
    createRealtimeHandler(deps).handleRealtimeUpdate(transferMessage('Boss'))

    expect(deps.conversations.value[0]?.customer).toMatchObject({
      name: 'Boss', customName: 'Boss', platformName: 'LINE Name'
    })
  })

  it('uses null customName when the customer has no nickname', () => {
    const { deps } = makeDeps()
    createRealtimeHandler(deps).handleRealtimeUpdate(transferMessage(null))

    expect(deps.conversations.value[0]?.customer).toMatchObject({
      name: 'LINE Name', customName: null, platformName: 'LINE Name'
    })
  })
})

describe('customer_profile_updated', () => {
  const seed = (customName: string | null): Conversation => ({
    id: 'conv-1',
    customer: {
      id: '9', name: customName ?? 'Old LINE', customName, platformName: 'Old LINE',
      platform: 'line', platformUserId: 'U1', createdAt: 0
    }
  }) as unknown as Conversation
  const profileMessage = {
    type: 'customer_profile_updated',
    data: { customerId: 9, changes: { displayName: 'New LINE' }, conversationIds: ['conv-1'] }
  } as unknown as WebSocketMessage

  it('updates platformName but keeps an active nickname as the display name', () => {
    const { deps } = makeDeps()
    const conv = seed('Boss')
    deps.conversations.value = [conv]
    deps.currentConversation.value = conv
    createRealtimeHandler(deps).handleRealtimeUpdate(profileMessage)

    expect(conv.customer).toMatchObject({ name: 'Boss', customName: 'Boss', platformName: 'New LINE' })
  })

  it('updates the display name when there is no nickname', () => {
    const { deps } = makeDeps()
    const conv = seed(null)
    deps.conversations.value = [conv]
    createRealtimeHandler(deps).handleRealtimeUpdate(profileMessage)

    expect(conv.customer).toMatchObject({ name: 'New LINE', platformName: 'New LINE' })
  })
})

describe('wait marker events (#223)', () => {
  it('applies awaitingSince from conversation_updated without polling', () => {
    const { deps } = makeDeps()
    const handler = createRealtimeHandler(deps)
    handler.handleRealtimeUpdate({ type: 'conversation_updated', conversationId: 'conv-1', data: { conversationId: 'conv-1', awaitingSince: null } } as WebSocketMessage)
    expect(deps.updateConversationStatus).toHaveBeenCalledWith('conv-1', { awaitingSince: null })
    expect(listMock).not.toHaveBeenCalled()
  })

  it('passes the backend marker on new_message to the store', () => {
    const { deps } = makeDeps()
    const handler = createRealtimeHandler(deps)
    handler.handleRealtimeUpdate({ type: 'new_message', conversationId: 'conv-1', data: { senderType: 'customer', awaitingSince: '2026-11-10T00:00:00.000Z' } } as WebSocketMessage)
    expect(deps.updateConversationFromWebSocketMessage).toHaveBeenCalledWith('conv-1',
      expect.objectContaining({ awaitingSince: '2026-11-10T00:00:00.000Z' }), expect.anything())
  })
})
