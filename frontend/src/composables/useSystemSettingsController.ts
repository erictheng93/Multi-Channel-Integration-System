/**
 * System Settings Controller Composable
 *
 * Central business logic for System Settings feature
 * Manages state, API calls, and user interactions
 *
 * Based on the Controller Pattern from ApiMonitor and ConversationDetail refactoring
 */

import { ref, reactive, computed, onUnmounted, getCurrentInstance } from 'vue'
import { systemApi } from '@/api/system'
import { SettingsIcon, AdvancedIcon, SystemIcon } from '@/components/icons'
import { useI18n } from '@/composables/useI18n'
import { createLogger } from '@/utils/logger'
import type { systemApi as SystemApiType } from '@/api/system'
import type {
  SystemSettings,
  AdvancedSettings,
  SettingsTab,
  MessageType,
  TabConfig
} from '@/types/system-settings'

type HealthData = NonNullable<Awaited<ReturnType<typeof SystemApiType.healthCheck>>['data']>

const frontendLogger = createLogger('useSystemSettingsController')

/**
 * 舊環境的 system_settings 可能以錯誤單位殘留數值（歷史 UI 曾把 messageTimeout
 * 存成「秒」、sessionExpiry 存成「小時」），落在表單 min/max 之外時整張表單會
 * 無法送出（HTML 驗證靜默擋下 submit）。載入時先按舊單位升級換算，再對齊表單
 * step 粒度並夾擠進表單有效範圍，保證表單永遠可儲存。
 */
export function normalizeAdvancedSettings(
  advanced: Partial<AdvancedSettings>
): Partial<AdvancedSettings> {
  const fit = (value: number, unit: number, min: number, max: number): number =>
    Math.min(max, Math.max(min, Math.round(value / unit) * unit))

  const normalized = { ...advanced }

  if (typeof normalized.messageTimeout === 'number') {
    // < 1000 → 歷史資料以「秒」儲存；正規單位為毫秒（表單以秒編輯，step 1s）
    const ms =
      normalized.messageTimeout < 1000
        ? normalized.messageTimeout * 1000
        : normalized.messageTimeout
    normalized.messageTimeout = fit(ms, 1000, 1000, 300000)
  }

  if (typeof normalized.cacheExpiry === 'number') {
    // < 60 → 歷史資料以「分鐘」儲存；正規單位為秒（表單以分鐘編輯，step 1min）
    const seconds =
      normalized.cacheExpiry < 60 ? normalized.cacheExpiry * 60 : normalized.cacheExpiry
    normalized.cacheExpiry = fit(seconds, 60, 60, 86400)
  }

  if (typeof normalized.sessionExpiry === 'number') {
    // < 300 → 歷史資料以「小時」儲存；正規單位為秒（表單以小時編輯，step 1h，
    // 下限取表單的 1 小時而非後端的 300 秒，確保換算後的值可被表單接受）
    const seconds =
      normalized.sessionExpiry < 300
        ? normalized.sessionExpiry * 3600
        : normalized.sessionExpiry
    normalized.sessionExpiry = fit(seconds, 3600, 3600, 604800)
  }

  return normalized
}

/**
 * System Settings Controller Composable
 *
 * @returns Controller object with state and methods
 */
export function useSystemSettingsController() {
  // ============================================================================
  // Composables
  // ============================================================================

  const { t } = useI18n()

  // ============================================================================
  // State Management
  // ============================================================================

  /** Loading state for initial load */
  const loading = ref(false)

  /** Saving state for save operations */
  const saving = ref(false)


  /** Processing state for system operations */
  const processing = ref(false)

  /** Health check results for each component */
  const healthCheckResults = ref<Array<{
    /** Backend component id (database, cache, r2, durable_object, queue) */
    key: string
    name: string
    status: 'healthy' | 'warning' | 'critical' | 'unknown'
    message: string
    responseTime?: number
  }>>([])

  /** Overall health status */
  const healthOverall = ref<{ status: string; message: string } | null>(null)

  /** Result of the on-demand LINE webhook test; only present after a deep check */
  const healthLineWebhook = ref<NonNullable<HealthData['deep']>['lineWebhook'] | null>(null)

  /** ISO time of the last completed health check */
  const healthCheckedAt = ref<string | null>(null)

  /** Why the latest health check produced no result; null once a check succeeds */
  const healthCheckError = ref<string | null>(null)

  /** Active settings tab */
  const activeTab = ref<SettingsTab>('general')

  /** Message for user feedback */
  const message = ref('')

  /** Message type for styling */
  const messageType = ref<MessageType>('success')

  /** All settings data */
  const settings = reactive<SystemSettings>({
    general: {
      systemName: '',
      contactEmail: '',
      timezone: 'Asia/Taipei',
      language: 'zh-TW'
    },
    advanced: {
      messageQueueSize: 1000,
      messageTimeout: 30000,
      cacheExpiry: 3600,
      sessionExpiry: 86400,
      enableRateLimit: true,
      enableLogging: true,
      enableMetrics: true,
      recallWindowSeconds: 0
    }
  })

  // ============================================================================
  // Computed Properties
  // ============================================================================

  /**
   * Tab configuration
   */
  const tabs = computed<TabConfig[]>(() => [
    { key: 'general', label: t('systemSettings.tabs.general'), icon: SettingsIcon },
    { key: 'advanced', label: t('systemSettings.tabs.advanced'), icon: AdvancedIcon },
    { key: 'system', label: t('systemSettings.tabs.system'), icon: SystemIcon }
  ])

  /**
   * Development environment flag
   */
  const isDev = computed(() => import.meta.env.DEV)

  // ============================================================================
  // Data Loading Methods
  // ============================================================================

  /**
   * Load all settings from backend
   */
  async function loadSettings(): Promise<void> {
    try {
      loading.value = true

      // Load basic settings
      const settingsResponse = await systemApi.getSettings()
      if (settingsResponse.success && settingsResponse.data) {
        // Safely merge settings
        if (settingsResponse.data.general) {
          Object.assign(settings.general, settingsResponse.data.general)
        }
        if (settingsResponse.data.advanced) {
          Object.assign(
            settings.advanced,
            normalizeAdvancedSettings(settingsResponse.data.advanced)
          )
        }
      }

      frontendLogger.debug('Loaded settings:', settings)
    } catch (error) {
      console.error('Failed to load settings:', error)
      showMessage(t('systemSettings.messages.loadFailed'), 'error')
    } finally {
      loading.value = false
    }
  }

  // ============================================================================
  // Save Settings Methods
  // ============================================================================

  /**
   * Save general settings
   */
  async function saveGeneralSettings(): Promise<void> {
    try {
      saving.value = true

      // Ensure language is always zh-TW
      const settingsToSave = {
        ...settings.general,
        language: 'zh-TW'
      }

      const response = await systemApi.updateSettings({ general: settingsToSave })

      if (response.success) {
        showMessage(t('systemSettings.messages.saveSuccess'), 'success')
      } else {
        const errorMessage = response.message || t('systemSettings.messages.saveFailed')
        showMessage(errorMessage, 'error')
        console.error('Settings save failed:', response)
      }
    } catch (error) {
      console.error('Failed to save general settings:', error)
      const errorMessage = error instanceof Error ? error.message : t('systemSettings.messages.saveFailed')
      showMessage(`${t('systemSettings.messages.saveFailed')}: ${errorMessage}`, 'error')
    } finally {
      saving.value = false
    }
  }

  /**
   * Save advanced settings
   *
   * @param updated form-local edits; without this the form's changes never
   *        reach the controller copy (the form clones props into local state)
   */
  async function saveAdvancedSettings(updated?: AdvancedSettings): Promise<void> {
    try {
      saving.value = true

      if (updated) {
        Object.assign(settings.advanced, updated)
      }

      const response = await systemApi.updateSettings({ advanced: settings.advanced })

      if (response.success) {
        showMessage(t('systemSettings.messages.saveSuccess'), 'success')
      } else {
        const errorMessage = response.message || t('systemSettings.messages.saveFailed')
        showMessage(errorMessage, 'error')
        console.error('Advanced settings save failed:', response)
      }
    } catch (error) {
      console.error('Failed to save advanced settings:', error)
      const errorMessage = error instanceof Error ? error.message : t('systemSettings.messages.saveFailed')
      showMessage(`${t('systemSettings.messages.saveFailed')}: ${errorMessage}`, 'error')
    } finally {
      saving.value = false
    }
  }

  /**
   * The last verdict says nothing about a system that could not be checked, so it must not stay on
   * screen after the toast is gone. Empty results also make the pages re-check on the next visit.
   */
  function recordHealthCheckFailure(reason: string): void {
    healthCheckError.value = reason
    healthOverall.value = null
    healthCheckResults.value = []
    healthLineWebhook.value = null
    healthCheckedAt.value = null
  }

  /**
   * Perform health check using the full /health/system endpoint
   *
   * @param deep also run the on-demand LINE webhook test (admin only)
   * @param announce show the result banner; the page runs a silent check when it opens
   */
  async function healthCheck(deep = false, announce = true): Promise<void> {
    try {
      processing.value = true

      const response = await systemApi.healthCheck(deep)
      const data = response.data

      if (data?.overall) {
        healthCheckError.value = null

        // Map overall status
        healthOverall.value = {
          status: data.overall.status,
          message: data.overall.message
        }

        // Map components to display list
        const componentNameMap: Record<string, string> = {
          'database': '資料庫 (D1)',
          'cache': '快取 (KV)',
          'r2': '物件儲存 (R2)',
          'durable_object': 'Durable Object',
          'queue': '佇列 (Queue)'
        }

        healthCheckedAt.value = data.overall.timestamp ?? new Date().toISOString()
        // The webhook test only runs on demand; a plain refresh keeps the last deep result.
        if (deep) {
          healthLineWebhook.value = data.deep?.lineWebhook ?? null
        }

        healthCheckResults.value = (data.components ?? []).map(c => ({
          key: c.component,
          name: componentNameMap[c.component] ?? c.component,
          status: c.status.status as 'healthy' | 'warning' | 'critical' | 'unknown',
          message: c.status.message,
          responseTime: c.status.responseTime
        }))

        if (announce) {
          const overallStatus = data.overall.status
          const statusText = overallStatus === 'healthy' ? '正常'
            : overallStatus === 'warning' ? '降級' : '異常'
          const msgType = overallStatus === 'healthy' ? 'success' : 'error'

          showMessage(`系統狀態: ${statusText}`, msgType as MessageType)
        }
      } else {
        recordHealthCheckFailure(response.message || '健康檢查失敗')
        showMessage(response.message || '健康檢查失敗', 'error')
      }
    } catch (error) {
      console.error('Health check failed:', error)
      const errorMessage = error instanceof Error ? error.message : '健康檢查失敗'
      recordHealthCheckFailure(errorMessage)
      showMessage(`健康檢查失敗: ${errorMessage}`, 'error')
    } finally {
      processing.value = false
    }
  }

  // ============================================================================
  // Utility Methods
  // ============================================================================

  /**
   * Show message to user
   */
  function showMessage(msg: string, type: MessageType): void {
    message.value = msg
    messageType.value = type

    // Auto-hide after 3 seconds
    setTimeout(() => {
      message.value = ''
    }, 3000)
  }

  /**
   * Get timezone display string
   */
  function getTimezoneDisplay(timezone: string): string {
    const timezoneMap: Record<string, string> = {
      'Asia/Taipei': '台北 (GMT+8)',
      'Asia/Tokyo': '東京 (GMT+9)',
      'America/New_York': '紐約 (GMT-5)',
      'Europe/London': '倫敦 (GMT+0)',
      'UTC': 'UTC (GMT+0)'
    }
    return timezoneMap[timezone] || timezone
  }

  /**
   * Format file size
   */
  function formatFileSize(bytes: number): string {
    if (bytes === 0) {return '0 B'}

    const k = 1024
    const sizes = ['B', 'KB', 'MB', 'GB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))

    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`
  }

  // ============================================================================
  // Lifecycle Methods
  // ============================================================================

  /**
   * Initialize controller
   */
  async function initialize(): Promise<void> {
    await loadSettings()
  }

  /**
   * Cleanup controller (call in onUnmounted)
   */
  function cleanup(): void {
    // Clear any timeouts or intervals
    // No cleanup needed currently
  }

  // Auto-cleanup on unmount (only if running inside a component)
  if (getCurrentInstance()) {
    onUnmounted(cleanup)
  }

  // ============================================================================
  // Public API
  // ============================================================================

  return {
    // State
    loading,
    saving,
    processing,
    activeTab,
    message,
    messageType,
    settings,

    // Computed
    tabs,
    isDev,

    // Data Loading
    loadSettings,

    // Save Settings
    saveGeneralSettings,
    saveAdvancedSettings,

    // System Maintenance
    healthCheck,
    healthCheckResults,
    healthOverall,
    healthLineWebhook,
    healthCheckedAt,
    healthCheckError,

    // Utilities
    showMessage,
    getTimezoneDisplay,
    formatFileSize,

    // Lifecycle
    initialize,
    cleanup
  }
}
