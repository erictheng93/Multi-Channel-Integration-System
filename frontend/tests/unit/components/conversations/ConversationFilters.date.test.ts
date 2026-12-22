/** The date inputs show the local day that was picked, not the UTC day of the stored instant. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import ConversationFilters from '@/components/conversation-list/ConversationFilters.vue'

describe('ConversationFilters date inputs', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('round-trips the picked date east of UTC', async () => {
    vi.stubEnv('TZ', 'Asia/Taipei')
    const wrapper = mount(ConversationFilters, {
      props: {
        filters: {
          updatedAfter: new Date('2026-12-22T00:00:00').toISOString(),
          updatedBefore: new Date('2026-12-23T23:59:59').toISOString()
        }
      }
    })
    await wrapper.findAll('.time-btn').find(b => b.text() === '自訂')?.trigger('click')

    const values = wrapper.findAll<HTMLInputElement>('input[type="date"]').map(i => i.element.value)
    expect(values).toEqual(['2026-12-22', '2026-12-23'])
  })
})
