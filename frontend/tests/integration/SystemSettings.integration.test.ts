/**
 * System Settings Integration Tests
 *
 * End-to-end tests for the complete SystemSettings shell + sidebar + routed pages
 * Tests user workflows and component interactions via nested routes
 *
 * Total: 8 tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import SystemSettings from '@/views/SystemSettings.vue'
import type { SystemSettings as SystemSettingsType } from '@/types/system-settings'

// Mock AppLayout
vi.mock('@/components/ui/AppLayout.vue', () => ({
  default: {
    name: 'AppLayout',
    template: '<div class="app-layout"><slot /></div>'
  }
}))

// Mock API modules
vi.mock('@/api/system', () => ({
  systemApi: {
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    healthCheck: vi.fn()
  }
}))

// Mock i18n
vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key
  }),
  createI18n: vi.fn(() => ({
    global: {
      t: (key: string) => key
    }
  }))
}))

/**
 * Create a router with the nested settings routes for testing
 */
function createTestRouter(_initialRoute = '/settings/general') {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/settings',
        component: SystemSettings,
        children: [
          { path: '', redirect: '/settings/general' },
          {
            path: 'general',
            name: 'SettingsGeneral',
            component: () => import('@/components/system-settings/pages/GeneralSettingsPage.vue')
          },
          {
            path: 'advanced',
            name: 'SettingsAdvanced',
            component: () => import('@/components/system-settings/pages/AdvancedSettingsPage.vue')
          },
          { path: 'maintenance', redirect: '/settings/maintenance/health' },
          {
            path: 'maintenance/health',
            name: 'SettingsMaintenanceHealth',
            component: () => import('@/components/system-settings/pages/SystemHealthPage.vue')
          }
        ]
      }
    ]
  })
}

describe('SystemSettings Integration Tests', () => {
  const mockSettings: SystemSettingsType = {
    general: {
      systemName: 'Test System',
      contactEmail: 'test@example.com',
      timezone: 'Asia/Taipei',
      language: 'zh-TW'
    },
    advanced: {
      messageQueueSize: 100,
      messageTimeout: 5000,
      cacheExpiry: 3600,
      sessionExpiry: 7200,
      enableRateLimit: true,
      enableLogging: true,
      enableMetrics: true
    }
  }

  beforeEach(async () => {
    const { systemApi } = await import('@/api/system')

    vi.mocked(systemApi.getSettings).mockResolvedValue({
      success: true,
      data: mockSettings
    })

    vi.mocked(systemApi.updateSettings).mockResolvedValue({ success: true })
  })

  it('should load and display settings on mount', async () => {
    const router = createTestRouter()
    await router.push('/settings/general')
    await router.isReady()

    const wrapper = mount(SystemSettings, {
      global: { plugins: [router] }
    })
    await flushPromises()

    expect(wrapper.find('.system-settings').exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'UiSectionNav' }).exists()).toBe(true)
  })

  it('should switch between tabs correctly via router navigation', async () => {
    const router = createTestRouter()
    await router.push('/settings/general')
    await router.isReady()

    const wrapper = mount(SystemSettings, {
      global: { plugins: [router] }
    })
    await flushPromises()

    // Initial route should show general page
    expect(wrapper.findComponent({ name: 'GeneralSettingsForm' }).exists()).toBe(true)

    await router.push('/settings/advanced')
    await flushPromises()

    expect(wrapper.findComponent({ name: 'AdvancedSettingsForm' }).exists()).toBe(true)
  })

  it('should save general settings successfully', async () => {
    const { systemApi } = await import('@/api/system')
    const router = createTestRouter()
    await router.push('/settings/general')
    await router.isReady()

    const wrapper = mount(SystemSettings, {
      global: { plugins: [router] }
    })
    await flushPromises()

    const generalForm = wrapper.findComponent({ name: 'GeneralSettingsForm' })
    await generalForm.vm.$emit('save')
    await flushPromises()

    expect(systemApi.updateSettings).toHaveBeenCalledTimes(1)
    expect(systemApi.updateSettings).toHaveBeenCalledWith({
      general: { ...mockSettings.general, language: 'zh-TW' }
    })
  })

  it('should save advanced settings', async () => {
    const { systemApi } = await import('@/api/system')
    const router = createTestRouter()
    await router.push('/settings/advanced')
    await router.isReady()

    const wrapper = mount(SystemSettings, {
      global: { plugins: [router] }
    })
    await flushPromises()

    const advancedForm = wrapper.findComponent({ name: 'AdvancedSettingsForm' })
    await advancedForm.vm.$emit('save')
    await flushPromises()

    expect(systemApi.updateSettings).toHaveBeenCalledTimes(1)
    expect(systemApi.updateSettings).toHaveBeenCalledWith({
      advanced: expect.objectContaining(mockSettings.advanced)
    })
  })

  it('keeps unsaved general edits dirty after saving another section', async () => {
    const router = createTestRouter()
    await router.push('/settings/general')
    await router.isReady()
    const wrapper = mount(SystemSettings, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('#systemName').setValue('Edited, not saved')
    await flushPromises()
    expect(wrapper.find('.settings-actions').exists()).toBe(true)

    await router.push('/settings/advanced')
    await flushPromises()
    wrapper.findComponent({ name: 'AdvancedSettingsForm' }).vm.$emit('save')
    await flushPromises()

    await router.push('/settings/general')
    await flushPromises()
    expect(wrapper.find('.settings-actions').exists()).toBe(true)
  })

  it('should navigate to health check page', async () => {
    const router = createTestRouter()
    await router.push('/settings/maintenance/health')
    await router.isReady()

    const wrapper = mount(SystemSettings, {
      global: { plugins: [router] }
    })
    await flushPromises()

    const healthPage = wrapper.findComponent({ name: 'SystemHealthPage' })
    expect(healthPage.exists()).toBe(true)
  })
})
