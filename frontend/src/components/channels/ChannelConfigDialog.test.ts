import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ChannelConfigDialog from './ChannelConfigDialog.vue'

const h = vi.hoisted(() => ({ start: vi.fn(), loadTeams: vi.fn(), update: vi.fn(), verify: vi.fn() }))
vi.mock('@/api/channels', () => ({ channelsApi: { update: h.update, verify: h.verify, create: vi.fn() } }))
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

describe('ChannelConfigDialog after save', () => {
  const channel = { id: 7, platform: 'line', config: '{"channelId":"abc"}', webhookConfig: '{}' }

  const submitEdit = async () => {
    const wrapper = mount(ChannelConfigDialog, {
      props: { show: false, channel: channel as never },
      global: { stubs: { Modal: { template: '<div><slot /><slot name="footer" /></div>' } } }
    })
    await wrapper.setProps({ show: true })
    for (const label of ['下一步', '更新頻道']) {
      await wrapper.findAll('button').find(b => b.text() === label)!.trigger('click')
      await flushPromises()
    }
    return wrapper
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    setActivePinia(createPinia())
    h.update.mockResolvedValue({ success: true, data: channel })
  })
  afterEach(() => vi.useRealTimers())

  it('stays open while verifying and closes only after the result was shown', async () => {
    let settle!: (_value: unknown) => void
    h.verify.mockReturnValue(new Promise(resolve => { settle = resolve }))
    const wrapper = await submitEdit()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(wrapper.text()).not.toContain('更新頻道')

    settle({ verified: true })
    await flushPromises()
    expect(wrapper.text()).toContain('頻道驗證成功')
    expect(wrapper.emitted('verified')).toEqual([[7]])
    expect(wrapper.emitted('close')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(3000)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('leaves a failed verification on screen', async () => {
    h.verify.mockResolvedValue({ verified: false, message: '憑證錯誤' })
    const wrapper = await submitEdit()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(wrapper.text()).toContain('憑證錯誤')
    expect(wrapper.emitted('close')).toBeUndefined()
  })
})
