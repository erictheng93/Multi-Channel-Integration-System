import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import TagSelector from './TagSelector.vue'

vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ isAdmin: false }) }))
vi.mock('@/services/tagCacheService', () => ({
  tagCacheService: {
    ensureTagsLoaded: async () => [{ id: 1, name: 'A' }, { id: 2, name: 'B' }]
  }
}))

const mountSelector = async (props: Record<string, unknown>) => {
  const wrapper = mount(TagSelector, {
    props: { modelValue: [], alwaysOpen: true, ...props },
    global: { stubs: { teleport: true } }
  })
  await flushPromises()
  return wrapper
}

it('emits on confirm, so a later customer switch cannot redirect the save', async () => {
  const wrapper = await mountSelector({})
  await wrapper.findAll('.tag-item')[0]!.trigger('click')
  await wrapper.get('.btn-confirm').trigger('click')
  expect(wrapper.emitted('update:modelValue')).toEqual([[[1]]])
  wrapper.unmount()
})

it('keeps a held tag that the tag list does not contain', async () => {
  const held = { id: 99, name: '團隊限定' }
  const wrapper = await mountSelector({ modelValue: [99], knownTags: [held] })
  expect(wrapper.text()).toContain('團隊限定')
  await wrapper.findAll('.tag-item')[0]!.trigger('click')
  await wrapper.get('.btn-confirm').trigger('click')
  expect((wrapper.emitted('change')![0]![0] as { id: number }[]).map(t => t.id)).toEqual([1, 99])
  wrapper.unmount()
})

it('does not open while disabled', async () => {
  const wrapper = await mountSelector({ alwaysOpen: false, disabled: true })
  expect(wrapper.get('.tag-trigger-btn').attributes('disabled')).toBeDefined()
  wrapper.unmount()
})
