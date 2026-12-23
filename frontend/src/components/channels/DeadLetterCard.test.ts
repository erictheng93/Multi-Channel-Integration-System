import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import DeadLetterCard from './DeadLetterCard.vue'

const h = vi.hoisted(() => ({ list: vi.fn(), replay: vi.fn(), success: vi.fn(), error: vi.fn() }))
vi.mock('@/api/channels', () => ({ getDeadLetters: h.list, replayDeadLetters: h.replay }))
vi.mock('@/composables/useToast', () => ({ default: { success: h.success, error: h.error } }))

const item = (id: string, replayable = true) => ({ id, storedAt: null, platform: 'line', customerName: `客戶${id}`, preview: '你好', replayable })
const open = async (items: unknown[], total = items.length) => {
  h.list.mockResolvedValue({ items, total })
  const wrapper = mount(DeadLetterCard)
  await flushPromises()
  return wrapper
}

describe('DeadLetterCard', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders nothing while there are no failed messages', async () => {
    expect((await open([])).find('section').exists()).toBe(false)
  })

  it('replays one message and removes only that row', async () => {
    const wrapper = await open([item('a'), item('b'), item('c', false)])
    expect(wrapper.text()).toContain('不需補回')
    h.replay.mockResolvedValue({ replayed: ['a'], failed: [] })
    await wrapper.findAll('button').find(b => b.text() === '補回對話')!.trigger('click')
    await flushPromises()
    expect(h.replay).toHaveBeenCalledWith(['a'])
    expect(wrapper.text()).not.toContain('客戶a')
    expect(wrapper.text()).toContain('客戶b')
    expect(h.success).toHaveBeenCalledOnce()
  })

  it('replays every replayable message at once and keeps the ones that failed', async () => {
    const wrapper = await open([item('a'), item('b'), item('c', false)])
    h.replay.mockResolvedValue({ replayed: ['a'], failed: ['b'] })
    await wrapper.findAll('button').find(b => b.text() === '補回這 2 則')!.trigger('click')
    await flushPromises()
    expect(h.replay).toHaveBeenCalledWith(['a', 'b'])
    expect(wrapper.text()).toContain('客戶b')
    expect(h.error).toHaveBeenCalledOnce()
  })

  it('says so when the list cannot be loaded', async () => {
    h.list.mockRejectedValue(new Error('x'))
    const wrapper = mount(DeadLetterCard)
    await flushPromises()
    expect(wrapper.text()).toContain('無法載入')
  })
})
