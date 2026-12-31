import { expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useTagsStore } from '@/stores/tags'
import TagConversationsModal from '@/components/customerTags/TagConversationsModal.vue'
import CustomerTags from './CustomerTags.vue'

vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ isAdmin: true }) }))
vi.mock('@/stores/websocket', () => ({ useWebSocketStore: () => ({ subscribe: () => 's', unsubscribe: () => {} }) }))
vi.mock('@/services/tagCacheService', () => ({
  tagCacheService: { getAllTags: () => [{ id: 1, name: 'old', color: '#000000', conversationCount: 1 }] },
}))

it('keeps the side panel on the current tag, and drops a deleted one', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  setActivePinia(createPinia())
  const store = useTagsStore()
  const wrapper = shallowMount(CustomerTags, {
    global: { stubs: { AppLayout: { template: '<div><slot /></div>' } } }
  })
  await flushPromises()
  const panelTag = () => wrapper.findAllComponents(TagConversationsModal)
    .find(w => w.props('inline') !== undefined && w.props('inline') !== false)?.props('tag')

  store.tags[0] = { ...store.tags[0]!, name: 'renamed' }
  await flushPromises()
  expect(panelTag()?.name).toBe('renamed')

  store.tags.splice(0, 1)
  await flushPromises()
  expect(panelTag()).toBeUndefined()
  wrapper.unmount()
  vi.unstubAllGlobals()
})
