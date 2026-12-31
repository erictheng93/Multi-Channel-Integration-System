import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChannelIntegration } from '@/api/channels'

const { update, remove, verify, showError, showSuccess, showDanger } = vi.hoisted(() => ({
  update: vi.fn(), remove: vi.fn(), verify: vi.fn(), showError: vi.fn(), showSuccess: vi.fn(), showDanger: vi.fn()
}))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showError, showSuccess }) }))
vi.mock('@/composables/useConfirmDialog', () => ({ useConfirmDialog: () => ({ showDanger }) }))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({}) }))
vi.mock('@/api/channels', () => ({
  channelsApi: { update, delete: remove, verify },
  parseConfig: vi.fn(),
  parseStats: vi.fn(),
  parseWebhookConfig: vi.fn()
}))

import { useChannelManagement } from './useChannelManagement'

const channel = () => ({ id: 7, platform: 'line', isActive: true }) as ChannelIntegration

describe('useChannelManagement when the server refuses', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    update.mockResolvedValue({ success: false, error: '權限不足' })
    remove.mockResolvedValue({ success: false, error: '權限不足' })
    showDanger.mockResolvedValue(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('rolls the toggle back and keeps the deleted row', async () => {
    const { channels, toggleChannelStatus, deleteChannel } = useChannelManagement()
    channels.value = [channel()]

    await toggleChannelStatus(channels.value[0]!)
    expect(channels.value[0]!.isActive).toBe(true)

    await deleteChannel(channels.value[0]!)
    expect(channels.value).toHaveLength(1)
    expect(showError).toHaveBeenCalledTimes(2)
  })
})

describe('useChannelManagement writes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    showDanger.mockResolvedValue(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('replaces the card after an edit instead of adding a second one', () => {
    const { channels, handleChannelCreated } = useChannelManagement()
    channels.value = [{ ...channel(), teamId: 3 }]

    handleChannelCreated({ id: 7, platform: 'line', isActive: false } as ChannelIntegration)

    expect(channels.value).toHaveLength(1)
    expect(channels.value[0]).toMatchObject({ isActive: false, teamId: 3 })
  })

  it('flips at once and ignores a second toggle while the first is pending', async () => {
    let settle!: (_value: unknown) => void
    update.mockReturnValue(new Promise(resolve => { settle = resolve }))
    const { channels, toggleChannelStatus } = useChannelManagement()
    channels.value = [channel()]

    const first = toggleChannelStatus(channels.value[0]!)
    expect(channels.value[0]!.isActive).toBe(false)
    await toggleChannelStatus(channels.value[0]!)
    expect(update).toHaveBeenCalledTimes(1)

    settle({ success: true })
    await first
    expect(showSuccess).toHaveBeenCalledTimes(1)
  })

  it('sends one verify and one delete per channel at a time', async () => {
    verify.mockReturnValue(new Promise(() => {}))
    const { channels, verifyChannel, deleteChannel } = useChannelManagement()
    channels.value = [channel()]

    void verifyChannel(channels.value[0]!)
    void verifyChannel(channels.value[0]!)
    await deleteChannel(channels.value[0]!)

    expect(verify).toHaveBeenCalledTimes(1)
    expect(remove).not.toHaveBeenCalled()
  })
})
