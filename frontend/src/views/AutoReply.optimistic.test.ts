import { expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useAutoReplyStore } from '@/stores/autoReply'
import RuleList from '@/components/auto-reply/RuleList.vue'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import AutoReply from './AutoReply.vue'

const showError = vi.hoisted(() => vi.fn())
const deleteRule = vi.hoisted(() => vi.fn())
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ contextTeamId: 1 }) }))
vi.mock('@/stores/preload', () => ({ usePreloadStore: () => ({ getTeams: () => [] }) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showError, showSuccess: vi.fn() }) }))
vi.mock('@/api/autoReply', async (original) => ({
  ...await original<object>(),
  deleteRule,
  updateRule: async () => { throw new Error('500') },
}))

it('toasts a failed toggle, and closes the delete dialog before the server answers', async () => {
  setActivePinia(createPinia())
  const store = useAutoReplyStore()
  const rule = { id: 1, name: 'R', isActive: true, conditions: [], actions: [] } as never
  vi.spyOn(store, 'fetchRules').mockImplementation(async () => { store.rules = [rule]; return undefined as never })
  vi.spyOn(store, 'fetchSchedules').mockResolvedValue(undefined as never)
  vi.spyOn(store, 'fetchLogs').mockResolvedValue(undefined as never)
  vi.spyOn(store, 'fetchStats').mockResolvedValue(undefined as never)
  deleteRule.mockReturnValue(new Promise(() => {}))
  const wrapper = shallowMount(AutoReply, {
    global: { stubs: { AppLayout: { template: '<div><slot /></div>' } } }
  })
  await flushPromises()
  const list = wrapper.findComponent(RuleList)

  list.vm.$emit('toggle-active', store.rules[0])
  await flushPromises()
  expect(showError).toHaveBeenCalledWith('切換規則失敗', expect.stringContaining('R'))

  list.vm.$emit('expand-rule', store.rules[0])
  list.vm.$emit('delete')
  await flushPromises()
  wrapper.findComponent(ConfirmDialog).vm.$emit('confirm')
  await flushPromises()
  expect(wrapper.findComponent(ConfirmDialog).exists()).toBe(false)
  expect(store.rules).toHaveLength(0)
  wrapper.unmount()
})
