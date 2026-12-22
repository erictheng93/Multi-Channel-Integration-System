import { describe, expect, it, vi } from 'vitest'

const { subscribe, fetch } = vi.hoisted(() => ({ subscribe: vi.fn(), fetch: { release: () => {} } }))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/stores/notifications', () => ({
  useNotificationsStore: () => ({
    notifications: [],
    fetchNotifications: () => new Promise<void>(resolve => { fetch.release = resolve }),
    fetchStats: vi.fn(),
    stopPolling: vi.fn(),
    startPolling: vi.fn()
  })
}))
vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: () => ({ isConnected: true, subscribe, unsubscribe: vi.fn(), connect: vi.fn() })
}))
vi.mock('@/api/notifications', () => ({
  notificationApi: { getSettings: vi.fn().mockResolvedValue({ success: false }) }
}))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showSuccess: vi.fn() }) }))

import { useNotificationController } from './useNotificationController'

describe('useNotificationController', () => {
  it('attaches nothing when the page is left while still loading', async () => {
    const addListener = vi.spyOn(document, 'addEventListener')
    const controller = useNotificationController()

    const initializing = controller.initialize()
    controller.cleanup()
    fetch.release()
    await initializing

    expect(subscribe).not.toHaveBeenCalled()
    expect(addListener).not.toHaveBeenCalledWith('keydown', expect.any(Function))
  })
})
