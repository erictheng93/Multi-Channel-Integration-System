import { describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import type { Conversation } from '@/types'

const saved = { id: 1, name: 'VIP', color: '#000000' }
const unsaved = { id: 2, name: '黑名單', color: '#000000' }

const { showError, refreshTags } = vi.hoisted(() => ({ showError: vi.fn(), refreshTags: vi.fn() }))

vi.mock('@/api/tags', () => ({
  getCustomerTags: vi.fn().mockResolvedValue({ success: true, data: [{ id: 1, name: 'VIP', color: '#000000' }] }),
  setCustomerTags: vi.fn().mockRejectedValue(new Error('500'))
}))
vi.mock('@/services/tagCacheService', () => ({ tagCacheService: { refreshTags } }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => ({}) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showSuccess: vi.fn(), showError }) }))

import ConversationHeader from './ConversationHeader.vue'
import TagSelector from '@/components/customer/TagSelector.vue'
import { getCustomerTags } from '@/api/tags'

const mountHeader = (customerId = '9') => shallowMount(ConversationHeader, {
  props: { conversation: { id: 'c1', status: 'active', customer: { id: customerId, name: 'A' } } as unknown as Conversation }
})

describe('ConversationHeader customer tags', () => {
  it('restores the previous tags when saving fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const wrapper = mountHeader()
    await flushPromises()

    const selector = wrapper.findComponent(TagSelector)
    selector.vm.$emit('update:modelValue', [1, 2])
    selector.vm.$emit('change', [saved, unsaved])
    await flushPromises()

    expect(wrapper.emitted('tags-change')!.at(-1)![0]).toEqual([saved])
    expect(selector.props('modelValue')).toEqual([1])
  })

  it('reloads tags and the tag list, and says so, when saving fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const wrapper = mountHeader()
    await flushPromises()
    vi.mocked(getCustomerTags).mockClear()

    wrapper.findComponent(TagSelector).vm.$emit('change', [saved, unsaved])
    await flushPromises()

    expect(refreshTags).toHaveBeenCalled()
    expect(getCustomerTags).toHaveBeenCalledWith(9)
    expect(showError).toHaveBeenLastCalledWith('客戶標籤更新失敗', expect.stringContaining('重新載入'))
  })

  it('keeps the selector disabled until the tags load, and offers a retry when they fail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(getCustomerTags).mockRejectedValueOnce(new Error('500'))
    const wrapper = mountHeader()
    expect(wrapper.findComponent(TagSelector).props('disabled')).toBe(true)
    await flushPromises()
    expect(wrapper.findComponent(TagSelector).exists()).toBe(false)

    await wrapper.get('.tag-retry-btn').trigger('click')
    await flushPromises()

    expect(wrapper.findComponent(TagSelector).props('disabled')).toBe(false)
    expect(wrapper.findComponent(TagSelector).props('modelValue')).toEqual([1])
  })

  it('disables the selector and drops the old tags when the customer changes', async () => {
    const wrapper = mountHeader()
    await flushPromises()
    vi.mocked(getCustomerTags).mockReturnValueOnce(new Promise(() => {}))

    await wrapper.setProps({ conversation: { id: 'c2', status: 'active', customer: { id: '10', name: 'B' } } as unknown as Conversation })

    const selector = wrapper.findComponent(TagSelector)
    expect(selector.props('disabled')).toBe(true)
    expect(selector.props('modelValue')).toEqual([])
  })
})
