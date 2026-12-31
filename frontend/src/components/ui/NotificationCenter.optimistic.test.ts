import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import NotificationCenter from './NotificationCenter.vue'
import { notificationApi } from '@/api/notifications'
import { useNotificationsStore } from '@/stores/notifications'

const { showError } = vi.hoisted(() => ({ showError: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showError }) }))

const item = { id: '1', userId: 'u', type: 'system', title: '只在最近清單', content: 'c', priority: 'normal', isRead: true, createdAt: '2026-01-01T00:00:00.000Z' } as const

describe('NotificationCenter delete', () => {
  it('does not bring a deleted item back from the recent fallback, and toasts a failure', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(notificationApi, 'getRecent').mockResolvedValue({ success: true, data: { notifications: [{ ...item }], count: 1, limit: 10 } })
    vi.spyOn(notificationApi, 'getUnreadCount').mockResolvedValue({ success: true, data: { count: 0, type: 'all' } })
    vi.spyOn(notificationApi, 'list').mockResolvedValue({ success: false })
    let settle!: (_value: { success: boolean }) => void
    vi.spyOn(notificationApi, 'delete').mockReturnValue(new Promise(resolve => { settle = resolve }))

    const wrapper = mount(NotificationCenter, {
      global: { plugins: [pinia], stubs: { teleport: true, RouterLink: true, NotificationItem: { name: 'NotificationItem', props: ['notification'], template: '<li class="row">{{ notification.title }}</li>' } } }
    })
    await flushPromises()
    await wrapper.find('button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.row')).toHaveLength(1)

    wrapper.findComponent({ name: 'NotificationItem' }).vm.$emit('delete')
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.row')).toHaveLength(0)

    settle({ success: false })
    await flushPromises()
    expect(wrapper.findAll('.row')).toHaveLength(1)
    expect(showError).toHaveBeenCalledTimes(1)
    useNotificationsStore().stopPolling()
    wrapper.unmount()
  })
})
