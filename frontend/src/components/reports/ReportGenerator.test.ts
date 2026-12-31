import { describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ReportGenerator from './ReportGenerator.vue'

const { generate, showError, push } = vi.hoisted(() => ({ generate: vi.fn(), showError: vi.fn(), push: vi.fn() }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showError, showSuccess: vi.fn() }) }))
vi.mock('@/api/reports', () => ({
  default: {
    generateReport: generate,
    listReports: vi.fn().mockResolvedValue({ reports: [] }),
    formatReportType: () => '摘要',
    getGeneratableOptions: () => ({ types: [{ value: 'conversation_summary' }], formats: [] }),
    getAvailableFormats: () => [],
    getTimeRangeOptions: () => []
  }
}))

describe('ReportGenerator failure', () => {
  it('toasts the error and leaves no generating state behind', async () => {
    setActivePinia(createPinia())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    generate.mockRejectedValue(new Error('超過上限'))
    const wrapper = shallowMount(ReportGenerator, {
      global: { stubs: { UiActionBar: { template: '<div><slot /></div>' } } }
    })
    await flushPromises()

    const button = wrapper.findAll('button').find(b => b.text() === '產生報表')!
    await button.trigger('click')
    await flushPromises()

    expect(showError).toHaveBeenCalledWith('報表生成失敗', '超過上限')
    expect(button.attributes('disabled')).toBeUndefined()
    expect(push).not.toHaveBeenCalled()
  })
})
