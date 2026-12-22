import { describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { notificationApi } from '@/api/notifications'
import UiEmptyState from '@/components/ui/UiEmptyState.vue'
import NotificationList from './NotificationList.vue'

vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: () => ({ isConnected: true, subscribe: vi.fn(), unsubscribe: vi.fn(), connect: vi.fn() })
}))

describe('NotificationList when loading fails', () => {
  it('shows an error with retry instead of an empty inbox', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const list = vi.spyOn(notificationApi, 'list').mockResolvedValue({ success: false, error: '500' } as never)
    vi.spyOn(notificationApi, 'getStats').mockResolvedValue({ success: false } as never)
    vi.spyOn(notificationApi, 'getSettings').mockResolvedValue({ success: false } as never)
    setActivePinia(createPinia())

    const wrapper = shallowMount(NotificationList, {
      global: { stubs: { AppLayout: { template: '<div><slot /></div>' }, UiEmptyState: false } }
    })
    await flushPromises()

    expect(wrapper.findComponent(UiEmptyState).props('title')).toBe('無法載入通知')
    await wrapper.find('.ui-empty-actions button').trigger('click')
    expect(list).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})
