import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type * as VueRouter from 'vue-router'

const push = vi.fn()
vi.mock('vue-router', async importOriginal => ({
  ...await importOriginal<typeof VueRouter>(),
  useRouter: () => ({ push })
}))
vi.mock('@/api/base', () => ({
  apiClient: {
    get: vi.fn().mockResolvedValue({ success: false, status: 404, error: 'Report not found' }),
    post: vi.fn(),
    delete: vi.fn(),
    downloadFile: vi.fn(),
    removeAuthHeader: vi.fn()
  }
}))

import router from '@/router'
import ReportViewer from './ReportViewer.vue'
import ReportDashboard from './ReportDashboard.vue'
import RetentionShelf from './dashboard/RetentionShelf.vue'
import DashboardHeader from './dashboard/DashboardHeader.vue'
import { summariseReport } from './reportViewerUtils'

const uuid = '123e4567-e89b-42d3-a456-426614174000'

describe('report routing', () => {
  beforeEach(() => {
    push.mockClear()
    setActivePinia(createPinia())
  })

  it('passes the URL id to the viewer as reportId', () => {
    const record = router.resolve(`/reports/${uuid}`).matched.at(-1)!
    const props = record.props.default as (_route: unknown) => Record<string, unknown>
    expect(props({ params: { id: uuid } })).toEqual({ reportId: uuid })
  })

  it('routes only report ids to the viewer', () => {
    expect(router.resolve(`/reports/${uuid}`).name).toBe('ReportViewer')
    expect(router.resolve(`/reports/report_${uuid}`).name).toBe('ReportViewer')
    for (const path of ['/reports/..%2F..%2Fx', '/reports/schedule', `/reports/${uuid}%2F..`]) {
      expect(router.resolve(path).name).toBe('NotFound')
    }
    expect(router.resolve('/reports/templates').name).toBe('ReportTemplates')
  })

  it('navigates from the dashboard instead of emitting to nobody', () => {
    const wrapper = shallowMount(ReportDashboard)
    wrapper.findComponent(RetentionShelf).vm.$emit('open', 'r1')
    wrapper.findComponent(DashboardHeader).vm.$emit('create-report')
    expect(push.mock.calls).toEqual([['/reports/r1'], ['/reports/generate']])
  })

  it('shows a not-found state for a missing report', async () => {
    const wrapper = shallowMount(ReportViewer, { props: { reportId: 'missing' } })
    await flushPromises()
    expect(wrapper.find('.error-message').text()).toBe('找不到這份報表')
  })

  it('turns a report file into tables for the formatted view', () => {
    const sections = summariseReport({ data: { totalConversations: 3, activeConversations: 2 } })
    expect(sections).toEqual([{ title: '對話統計', rows: [['對話總數', 3], ['進行中', 2]] }])
  })
})
