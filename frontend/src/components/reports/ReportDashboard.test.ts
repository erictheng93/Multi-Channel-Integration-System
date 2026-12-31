import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ReportDashboard from './ReportDashboard.vue'
import ReportsSection from './dashboard/ReportsSection.vue'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'

const { list, remove, download, showError, showSuccess } = vi.hoisted(() => ({
  list: vi.fn(), remove: vi.fn(), download: vi.fn(), showError: vi.fn(), showSuccess: vi.fn()
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showError, showSuccess, showWarning: vi.fn() }) }))
vi.mock('@/api/reports', () => ({
  default: { listReports: list, deleteReport: remove, downloadReport: download, formatReportType: (t: string) => t, getGeneratableOptions: () => ({ types: [] }) }
}))

const report = { id: 'r1', title: '週報', status: 'completed', downloadUrl: '/x', createdAt: '2026-01-01T00:00:00.000Z' }

const setup = async () => {
  const wrapper = shallowMount(ReportDashboard)
  await flushPromises()
  return wrapper
}

describe('ReportDashboard writes', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    list.mockResolvedValue({ reports: [report], pagination: { total: 1 } })
  })

  it('deletes once with a loading dialog and reports a failure', async () => {
    let fail!: (_reason: Error) => void
    remove.mockReturnValue(new Promise((_resolve, reject) => { fail = reject }))
    const wrapper = await setup()
    wrapper.findComponent(ReportsSection).vm.$emit('delete-report', report as never)
    await flushPromises()

    const dialog = wrapper.findComponent(ConfirmDialog)
    dialog.vm.$emit('confirm')
    dialog.vm.$emit('confirm')
    await flushPromises()
    expect(remove).toHaveBeenCalledTimes(1)
    expect(dialog.props('loading')).toBe(true)

    fail(new Error('no'))
    await flushPromises()
    expect(showError).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(ConfirmDialog).exists()).toBe(false)
  })

  it('export all downloads each completed report and names the ones that failed', async () => {
    download.mockRejectedValue(new Error('no'))
    const wrapper = await setup()

    wrapper.findComponent(ReportsSection).vm.$emit('export-all')
    wrapper.findComponent(ReportsSection).vm.$emit('export-all')
    await flushPromises()

    expect(download).toHaveBeenCalledTimes(1)
    expect(showError).toHaveBeenCalledWith('1 份報表下載失敗', '週報')
  })
})
