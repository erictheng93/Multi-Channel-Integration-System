import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ActivityLog from './ActivityLog.vue'
import { activitiesApi } from '@/api/activities'
import { apiClient } from '@/api'
import { useWebSocketStore } from '@/stores/websocket'

const routePath = vi.hoisted(() => ({ value: '/activities' }))

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: routePath.value }),
}))

vi.mock('@/api/activities', () => ({
  activitiesApi: {
    list: vi.fn(),
    getOverview: vi.fn(),
    export: vi.fn(),
  },
}))

vi.mock('@/api', () => ({
  apiClient: {
    get: vi.fn(),
  },
}))

vi.mock('@/components/icons', () => ({
  LoginIcon: { template: '<svg />', props: ['size'] },
  LogoutIcon: { template: '<svg />', props: ['size'] },
  ChatIcon: { template: '<svg />', props: ['size'] },
  UsersIcon: { template: '<svg />', props: ['size'] },
  ForwardIcon: { template: '<svg />', props: ['size'] },
  XIcon: { template: '<svg />', props: ['size'] },
  RefreshIcon: { template: '<svg />', props: ['size', 'spinning'] },
  CogIcon: { template: '<svg />', props: ['size'] },
  UserPlusIcon: { template: '<svg />', props: ['size'] },
  UserIcon: { template: '<svg />', props: ['size'] },
  TagIcon: { template: '<svg />', props: ['size'] },
  TrashIcon: { template: '<svg />', props: ['size'] },
  ClockIcon: { template: '<svg />', props: ['size'] },
  SendIcon: { template: '<svg />', props: ['size'] },
  FileIcon: { template: '<svg />', props: ['size'] },
  DownloadIcon: { template: '<svg />', props: ['size'] },
}))

const AppLayoutStub = { template: '<main><slot /></main>' }
const ActivityStatsCardsStub = { template: '<section />', props: ['overview', 'loading'] }
const ActivityFilterPillsStub = { template: '<section />', props: ['filters', 'dateRange', 'customDateRange', 'users'] }
const ActivityPaginationStub = { template: '<nav />', props: ['currentPage', 'totalPages', 'totalRecords', 'loading'] }
const ActivityEmptyStateStub = { template: '<section class="empty-state-stub" />', props: ['variant'] }
const ActivityTimelineStub = {
  template: '<button class="timeline-stub" @click="$emit(\'restored\', 5)" />',
  props: ['activities'],
  emits: ['restored'],
}

function mountView() {
  return mount(ActivityLog, {
    global: {
      stubs: {
        AppLayout: AppLayoutStub,
        ActivityStatsCards: ActivityStatsCardsStub,
        ActivityFilterPills: ActivityFilterPillsStub,
        ActivityTimeline: ActivityTimelineStub,
        ActivityPagination: ActivityPaginationStub,
        ActivityEmptyState: ActivityEmptyStateStub,
      },
    },
  })
}

describe('ActivityLog restore refresh integration', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(activitiesApi.list).mockResolvedValue({
      success: true,
      data: {
        items: [
          {
            id: 5,
            userId: 'agent-1',
            userName: 'Alice',
            userRole: 'agent',
            action: 'tag_delete',
            resourceType: 'tag',
            createdAt: '2026-05-26T10:00:00.000Z',
          },
        ],
        page: 2,
        pageSize: 50,
        total: 1,
        totalPages: 1,
      },
    } as Awaited<ReturnType<typeof activitiesApi.list>>)
    vi.mocked(activitiesApi.getOverview).mockResolvedValue({ success: true, data: null } as never)
    vi.mocked(apiClient.get).mockResolvedValue({ success: true, data: [] } as never)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reloads the current page when the timeline emits restored', async () => {
    const wrapper = mountView()
    await flushPromises()

    vi.useFakeTimers()
    await wrapper.find('.timeline-stub').trigger('click')
    await vi.advanceTimersByTimeAsync(500)

    expect(activitiesApi.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, pageSize: 50 }),
    )
  })

  it('reloads once behind the rendered timeline', async () => {
    const ws = useWebSocketStore()
    const subscribeSpy = vi.spyOn(ws, 'subscribe')
    const wrapper = mountView()
    await flushPromises()
    vi.mocked(activitiesApi.list).mockClear().mockReturnValue(new Promise(() => {}))

    vi.useFakeTimers()
    await wrapper.find('.timeline-stub').trigger('click')
    subscribeSpy.mock.calls[0]?.[1]({ type: 'resource.restored' })
    await vi.advanceTimersByTimeAsync(500)

    expect(activitiesApi.list).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.timeline-stub').exists()).toBe(true)
  })

  it.each([
    ['EXPORT_TOO_LARGE', '超過 5,000 筆，請縮小篩選範圍後再匯出'],
    [undefined, '匯出失敗，請稍後再試'],
  ])('shows why an export failed (%s)', async (code, message) => {
    vi.mocked(activitiesApi.export).mockResolvedValue({ success: false, error: 'Export failed', code } as never)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.find('[aria-label="匯出記錄"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('.activity-log__error').text()).toBe(message)
  })

  it('subscribes to activity channel and reloads on resource.restored websocket messages', async () => {
    const ws = useWebSocketStore()
    const subscribeSpy = vi.spyOn(ws, 'subscribe')
    const unsubscribeSpy = vi.spyOn(ws, 'unsubscribe')
    const wrapper = mountView()
    await flushPromises()

    expect(subscribeSpy).toHaveBeenCalledWith('activity', expect.any(Function))
    const handler = subscribeSpy.mock.calls[0]?.[1]

    vi.useFakeTimers()
    handler?.({ type: 'resource.restored' })
    await vi.advanceTimersByTimeAsync(500)

    expect(activitiesApi.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, pageSize: 50 }),
    )

    wrapper.unmount()
    expect(unsubscribeSpy).toHaveBeenCalled()
  })
})

describe('ActivityLog custom date filter', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(activitiesApi.list).mockResolvedValue({ success: true, data: { items: [] } } as never)
  })

  it('covers the whole of both picked Taipei days', async () => {
    const wrapper = mountView()
    await flushPromises()
    const pills = wrapper.findComponent(ActivityFilterPillsStub)
    pills.vm.$emit('update:dateRange', 'custom')
    pills.vm.$emit('update:customDateRange', { start: '2026-12-05', end: '2026-12-05' })
    pills.vm.$emit('apply')
    await flushPromises()

    expect(activitiesApi.list).toHaveBeenLastCalledWith(expect.objectContaining({
      startDate: '2026-12-04T16:00:00.000Z',
      endDate: '2026-12-05T15:59:59.999Z'
    }))
  })
})
