import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import TagSelector from './TagSelector.vue'

vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ isAdmin: false }) }))
vi.mock('@/services/tagCacheService', () => ({
  tagCacheService: {
    ensureTagsLoaded: async () => {},
    getAllTags: () => [{ id: 1, name: 'A' }, { id: 2, name: 'B' }]
  }
}))

it('emits only the latest selection 500 ms after the last confirmation', async () => {
  vi.useFakeTimers()
  const wrapper = mount(TagSelector, {
    props: { modelValue: [], alwaysOpen: true },
    global: { stubs: { teleport: true } }
  })
  try {
    const tags = wrapper.findAll('.tag-item')
    await tags[0]!.trigger('click')
    await wrapper.get('.btn-confirm').trigger('click')
    vi.advanceTimersByTime(100)
    await tags[1]!.trigger('click')
    await wrapper.get('.btn-confirm').trigger('click')
    vi.advanceTimersByTime(499)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    vi.advanceTimersByTime(1)
    expect(wrapper.emitted('update:modelValue')).toEqual([[[1, 2]]])
  } finally {
    wrapper.unmount()
    vi.useRealTimers()
  }
})
