import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import TagSelector from './TagSelector.vue'

const auth = vi.hoisted(() => ({ isAdmin: false }))
const createTag = vi.hoisted(() => vi.fn())
const showError = vi.hoisted(() => vi.fn())
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/api/tags', () => ({ createTag }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showError }) }))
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

it('sends one create while busy, then toasts and keeps the query on failure', async () => {
  auth.isAdmin = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let reject!: (_e: Error) => void
  createTag.mockReturnValueOnce(new Promise((_, r) => { reject = r }))
  const wrapper = await mountSelector({})
  await wrapper.get('.search-input').setValue('New')
  await wrapper.get('.create-tag-btn').trigger('click')
  await wrapper.get('.create-tag-btn').trigger('click')
  expect(createTag).toHaveBeenCalledOnce()
  expect(wrapper.get('.create-tag-btn').attributes('disabled')).toBeDefined()
  expect(wrapper.get('.create-tag-btn').text()).toBe('創建中...')
  reject(new Error('500'))
  await flushPromises()
  expect(showError).toHaveBeenCalledOnce()
  expect((wrapper.get('.search-input').element as HTMLInputElement).value).toBe('New')
  wrapper.unmount()
  auth.isAdmin = false
})
