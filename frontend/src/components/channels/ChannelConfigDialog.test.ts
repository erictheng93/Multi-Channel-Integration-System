import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ChannelConfigDialog from './ChannelConfigDialog.vue'

const h = vi.hoisted(() => ({ start: vi.fn(), loadTeams: vi.fn() }))
vi.mock('@/composables/useShopeeChannel', () => ({ startShopeeAuthorization: h.start }))
vi.mock('@/composables/useToast', () => ({ default: { error: vi.fn() } }))
vi.mock('@/stores/team', () => ({ useTeamStore: () => ({ teams: [{ id: 3, name: '客服一組' }], loadTeams: h.loadTeams }) }))

describe('ChannelConfigDialog', () => {
  beforeEach(() => { vi.clearAllMocks(); setActivePinia(createPinia()) })

  it('offers only Shopee and authorizes the chosen team', async () => {
    const wrapper = mount(ChannelConfigDialog, {
      props: { show: true },
      global: { stubs: { Modal: { template: '<div><slot /><slot name="footer" /></div>' } } }
    })
    const cards = wrapper.findAll('.platform-card')
    expect(cards).toHaveLength(1)
    expect(cards[0]!.text()).toContain('蝦皮')
    for (const name of ['LINE', 'Facebook', 'WhatsApp']) { expect(wrapper.find('.platform-selector').text()).not.toContain(name) }

    await cards[0]!.trigger('click')
    await wrapper.findAll('button').find(b => b.text() === '下一步')!.trigger('click')
    await flushPromises()
    expect(wrapper.find('select#shopee-team').exists()).toBe(true)
    expect(wrapper.find('input').exists()).toBe(false)
    await wrapper.findAll('button').find(b => b.text() === '前往蝦皮授權')!.trigger('click')
    expect(h.start).toHaveBeenCalledWith(3)
  })
})
