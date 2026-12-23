import { describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import type { Conversation } from '@/types'

const saved = { id: 1, name: 'VIP', color: '#000000' }
const unsaved = { id: 2, name: '黑名單', color: '#000000' }

vi.mock('@/api/tags', () => ({
  getCustomerTags: vi.fn().mockResolvedValue({ success: true, data: [{ id: 1, name: 'VIP', color: '#000000' }] }),
  setCustomerTags: vi.fn().mockRejectedValue(new Error('500'))
}))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => ({}) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showSuccess: vi.fn(), showError: vi.fn() }) }))

import ConversationHeader from './ConversationHeader.vue'
import TagSelector from '@/components/customer/TagSelector.vue'

describe('ConversationHeader customer tags', () => {
  it('restores the previous tags when saving fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const wrapper = shallowMount(ConversationHeader, {
      props: { conversation: { id: 'c1', status: 'active', customer: { id: '9', name: 'A' } } as unknown as Conversation }
    })
    await flushPromises()

    const selector = wrapper.findComponent(TagSelector)
    selector.vm.$emit('update:modelValue', [1, 2])
    selector.vm.$emit('change', [saved, unsaved])
    await flushPromises()

    expect(wrapper.emitted('tags-change')!.at(-1)![0]).toEqual([saved])
    expect(selector.props('modelValue')).toEqual([1])
  })
})
