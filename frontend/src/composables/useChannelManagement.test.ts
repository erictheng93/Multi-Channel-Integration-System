import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChannelIntegration } from '@/api/channels'

const { update, remove } = vi.hoisted(() => ({ update: vi.fn(), remove: vi.fn() }))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({}) }))
vi.mock('@/api/channels', () => ({
  channelsApi: { update, delete: remove },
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
    vi.spyOn(window, 'alert').mockImplementation(() => {})
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('rolls the toggle back and keeps the deleted row', async () => {
    const { channels, toggleChannelStatus, deleteChannel } = useChannelManagement()
    channels.value = [channel()]

    await toggleChannelStatus(channels.value[0]!)
    expect(channels.value[0]!.isActive).toBe(true)

    await deleteChannel(channels.value[0]!)
    expect(channels.value).toHaveLength(1)
    expect(window.alert).toHaveBeenCalledTimes(2)
  })
})
