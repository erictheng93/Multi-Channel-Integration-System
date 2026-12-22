import { describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useAutoReplyStore } from '@/stores/autoReply'
import UiEmptyState from '@/components/ui/UiEmptyState.vue'
import RuleList from '@/components/auto-reply/RuleList.vue'
import AutoReply from './AutoReply.vue'

vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ contextTeamId: 1 }) }))
vi.mock('@/stores/preload', () => ({ usePreloadStore: () => ({ getTeams: () => [] }) }))

describe('AutoReply when loading fails', () => {
  it('shows an error with retry instead of an empty rule list', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setActivePinia(createPinia())
    const store = useAutoReplyStore()
    const fetchRules = vi.spyOn(store, 'fetchRules').mockRejectedValue(new Error('500'))
    vi.spyOn(store, 'fetchSchedules').mockResolvedValue(undefined as never)
    vi.spyOn(store, 'fetchLogs').mockResolvedValue(undefined as never)
    vi.spyOn(store, 'fetchStats').mockResolvedValue(undefined as never)

    const wrapper = shallowMount(AutoReply, {
      global: { stubs: { AppLayout: { template: '<div><slot /></div>' }, UiEmptyState: false } }
    })
    await flushPromises()

    expect(wrapper.findComponent(RuleList).exists()).toBe(false)
    expect(wrapper.findComponent(UiEmptyState).props('title')).toBe('無法載入自動回覆設定')
    await wrapper.find('.ui-empty-actions button').trigger('click')
    expect(fetchRules).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})
