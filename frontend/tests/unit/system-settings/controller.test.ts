/**
 * System Settings Controller Unit Tests
 *
 * Tests for useSystemSettingsController composable
 * Covers all business logic, state management, and API interactions
 *
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useSystemSettingsController } from '@/composables/useSystemSettingsController'
import type { SystemSettings } from '@/types/system-settings'

// Mock modules
vi.mock('@/api/system', () => ({
  systemApi: {
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    healthCheck: vi.fn()
  }
}))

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

describe('System Settings Controller', () => {
  let controller: ReturnType<typeof useSystemSettingsController>

  beforeEach(async () => {
    // Setup default mocks for all API methods
    const { systemApi } = await import('@/api/system')

    vi.mocked(systemApi.getSettings).mockResolvedValue({
      success: true,
      data: {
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
      } as SystemSettings
    })

    vi.mocked(systemApi.updateSettings).mockResolvedValue({ success: true })
    vi.mocked(systemApi.healthCheck).mockResolvedValue({ success: true })
    controller = useSystemSettingsController()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('Initialization', () => {
    it('should initialize with default state values', () => {
      expect(controller.loading.value).toBe(false)
      expect(controller.saving.value).toBe(false)
      expect(controller.processing.value).toBe(false)
      expect(controller.activeTab.value).toBe('general')
    })

    it('should have valid tabs configuration', () => {
      const tabs = controller.tabs.value

      expect(tabs).toHaveLength(3)
      expect(tabs[0].key).toBe('general')
      expect(tabs[1].key).toBe('advanced')
      expect(tabs[2].key).toBe('system')
    })

    it('should initialize settings with default values', () => {
      expect(controller.settings.general).toBeDefined()
      expect(controller.settings.advanced).toBeDefined()
    })

    it('should call loadSettings on initialize', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.getSettings).mockResolvedValue({
        success: true,
        data: {} as SystemSettings
      })

      await controller.initialize()

      expect(systemApi.getSettings).toHaveBeenCalled()
    })

    it('should handle initialization errors gracefully', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.getSettings).mockRejectedValue(new Error('API Error'))

      await controller.initialize()

      expect(controller.loading.value).toBe(false)
    })
  })

  describe('State Management', () => {
    it('should update loading state correctly', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.getSettings).mockImplementation(() => {
        expect(controller.loading.value).toBe(true)
        return Promise.resolve({ success: true, data: {} as SystemSettings })
      })

      await controller.loadSettings()

      expect(controller.loading.value).toBe(false)
    })

    it('should update saving state correctly', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.updateSettings).mockImplementation(() => {
        expect(controller.saving.value).toBe(true)
        return Promise.resolve({ success: true })
      })

      await controller.saveGeneralSettings()

      expect(controller.saving.value).toBe(false)
    })

  })

  describe('Data Loading', () => {
    it('should load settings successfully', async () => {
      const { systemApi } = await import('@/api/system')
      const mockSettings: SystemSettings = {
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

      vi.mocked(systemApi.getSettings).mockResolvedValue({
        success: true,
        data: mockSettings
      })

      await controller.loadSettings()

      expect(controller.settings.general.systemName).toBe('Test System')
    })

    it('should handle loadSettings error', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.getSettings).mockRejectedValue(new Error('Network error'))

      await controller.loadSettings()

      expect(controller.message.value).toBeTruthy()
      expect(controller.messageType.value).toBe('error')
    })

  })

  describe('Save Settings', () => {
    it('should save general settings successfully', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.updateSettings).mockResolvedValue({ success: true })

      await controller.saveGeneralSettings()

      expect(systemApi.updateSettings).toHaveBeenCalled()
      expect(controller.message.value).toBeTruthy()
      expect(controller.messageType.value).toBe('success')
    })

    it('should handle general settings save error', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.updateSettings).mockRejectedValue(new Error('Save failed'))

      await controller.saveGeneralSettings()

      expect(controller.messageType.value).toBe('error')
    })

    it('should save advanced settings successfully', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.updateSettings).mockResolvedValue({ success: true })

      await controller.saveAdvancedSettings()

      expect(systemApi.updateSettings).toHaveBeenCalled()
      expect(controller.messageType.value).toBe('success')
    })

    it('should handle advanced settings save error', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.updateSettings).mockRejectedValue(new Error('Save failed'))

      await controller.saveAdvancedSettings()

      expect(controller.messageType.value).toBe('error')
    })
  })

  describe('System Maintenance', () => {
    it('should perform health check successfully', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.healthCheck).mockResolvedValue({
        success: true,
        data: {
          overall: { status: 'healthy', message: 'All systems operational', timestamp: new Date().toISOString() },
          components: [
            { component: 'database', version: '1.0', status: { status: 'healthy', message: 'OK', timestamp: new Date().toISOString(), responseTime: 5 }, lastCheck: new Date().toISOString(), checkInterval: 30 },
            { component: 'cache', version: '1.0', status: { status: 'healthy', message: 'OK', timestamp: new Date().toISOString(), responseTime: 2 }, lastCheck: new Date().toISOString(), checkInterval: 30 }
          ],
          infrastructure: {},
          performance: { apiResponseTime: 10, databaseQueryTime: 5, cacheHitRate: 0.95 }
        }
      })

      await controller.healthCheck()

      expect(systemApi.healthCheck).toHaveBeenCalled()
      expect(controller.messageType.value).toBe('success')
    })

    it('should handle health check with warning status', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.healthCheck).mockResolvedValue({
        success: true,
        data: {
          overall: { status: 'warning', message: 'Some components degraded', timestamp: new Date().toISOString() },
          components: [
            { component: 'database', version: '1.0', status: { status: 'healthy', message: 'OK', timestamp: new Date().toISOString(), responseTime: 5 }, lastCheck: new Date().toISOString(), checkInterval: 30 },
            { component: 'cache', version: '1.0', status: { status: 'warning', message: 'High latency', timestamp: new Date().toISOString(), responseTime: 200 }, lastCheck: new Date().toISOString(), checkInterval: 30 }
          ],
          infrastructure: {},
          performance: { apiResponseTime: 50, databaseQueryTime: 5, cacheHitRate: 0.5 }
        }
      })

      await controller.healthCheck()

      // Non-healthy status is treated as 'error' type in the implementation
      expect(controller.messageType.value).toBe('error')
    })

    it('should handle health check with critical status', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.healthCheck).mockResolvedValue({
        success: true,
        data: {
          overall: { status: 'critical', message: 'System unhealthy', timestamp: new Date().toISOString() },
          components: [
            { component: 'database', version: '1.0', status: { status: 'critical', message: 'Connection failed', timestamp: new Date().toISOString() }, lastCheck: new Date().toISOString(), checkInterval: 30 },
            { component: 'cache', version: '1.0', status: { status: 'critical', message: 'Unavailable', timestamp: new Date().toISOString() }, lastCheck: new Date().toISOString(), checkInterval: 30 }
          ],
          infrastructure: {},
          performance: { apiResponseTime: 0, databaseQueryTime: 0, cacheHitRate: 0 }
        }
      })

      await controller.healthCheck()

      expect(controller.messageType.value).toBe('error')
    })

    it('should handle health check with missing overall data', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.healthCheck).mockResolvedValue({
        success: true,
        data: undefined,
        message: '健康檢查失敗'
      })

      await controller.healthCheck()

      expect(controller.messageType.value).toBe('error')
    })
  })

  describe('Failed health check', () => {
    async function checkHealthy() {
      const { systemApi } = await import('@/api/system')
      const at = new Date().toISOString()
      vi.mocked(systemApi.healthCheck).mockResolvedValueOnce({
        success: true,
        data: {
          overall: { status: 'healthy', message: 'OK', timestamp: at },
          components: [
            { component: 'database', version: '1.0', status: { status: 'healthy', message: 'OK', timestamp: at, responseTime: 5 }, lastCheck: at, checkInterval: 30 }
          ],
          infrastructure: {},
          performance: { apiResponseTime: 10, databaseQueryTime: 5, cacheHitRate: 0.95 }
        }
      })
      await controller.healthCheck()
      expect(controller.healthOverall.value?.status).toBe('healthy')
    }

    function expectNoVerdictLeft(reason: string) {
      expect(controller.healthOverall.value).toBeNull()
      expect(controller.healthCheckResults.value).toEqual([])
      expect(controller.healthCheckedAt.value).toBeNull()
      expect(controller.healthCheckError.value).toBe(reason)
    }

    it('drops the previous verdict when the backend cannot be reached', async () => {
      const { systemApi } = await import('@/api/system')
      await checkHealthy()
      vi.mocked(systemApi.healthCheck).mockRejectedValueOnce(new Error('Network down'))

      await controller.healthCheck()

      expectNoVerdictLeft('Network down')
    })

    it('drops the previous verdict when the response has no health payload', async () => {
      const { systemApi } = await import('@/api/system')
      await checkHealthy()
      vi.mocked(systemApi.healthCheck).mockResolvedValueOnce({ success: false, message: 'Unavailable' })

      await controller.healthCheck()

      expectNoVerdictLeft('Unavailable')
    })

    it('clears the failure once a check succeeds', async () => {
      const { systemApi } = await import('@/api/system')
      vi.mocked(systemApi.healthCheck).mockRejectedValueOnce(new Error('Network down'))
      await controller.healthCheck()
      expect(controller.healthCheckError.value).toBe('Network down')

      await checkHealthy()

      expect(controller.healthCheckError.value).toBeNull()
    })
  })

  describe('Utility Functions', () => {
    it('should show message with correct type', () => {
      controller.showMessage('Test message', 'success')

      expect(controller.message.value).toBe('Test message')
      expect(controller.messageType.value).toBe('success')
    })

    it('should format timezone display correctly', () => {
      const display = controller.getTimezoneDisplay('Asia/Taipei')

      // The function returns either a Chinese display name or the original timezone
      // If the timezone is in the map, it returns the Chinese display (e.g., '台北 (GMT+8)')
      // Otherwise it returns the original timezone string
      expect(display).toBeTruthy()
    })

    it('should format file size correctly', () => {
      expect(controller.formatFileSize(500)).toContain('B')
      expect(controller.formatFileSize(2048)).toContain('KB')
      expect(controller.formatFileSize(2097152)).toContain('MB')
    })
  })
})
