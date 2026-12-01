/**
 * System Settings Type Definitions
 *
 * Complete type definitions for SystemSettings component refactoring
 * Includes all settings, integrations, backups, and UI state types
 */

import type { Component, InjectionKey } from 'vue'
import type { useSystemSettingsController } from '@/composables/useSystemSettingsController'

// ============================================================================
// Settings Data Types
// ============================================================================

/**
 * General system settings
 */
export interface GeneralSettings {
  systemName: string
  contactEmail: string
  timezone: string
  language: string
}

/**
 * Result of the most recent connection test (persisted server-side, no secrets)
 */
export interface IntegrationLastTest {
  status: 'success' | 'error'
  message: string
  latencyMs: number
  testedAt: string
}

/**
 * Advanced system configuration
 */
export interface AdvancedSettings {
  messageQueueSize: number
  messageTimeout: number
  cacheExpiry: number
  sessionExpiry: number
  enableRateLimit: boolean
  enableLogging: boolean
  enableMetrics: boolean
  /** 訊息可撤回窗口（秒）：0=關閉（立即發送），允許 0/30/60/120/300 */
  recallWindowSeconds: number
}

/**
 * Complete system settings
 */
export interface SystemSettings {
  general: GeneralSettings
  advanced: AdvancedSettings
}

// ============================================================================
// Status and State Types
// ============================================================================

/**
 * Settings tab identifiers
 */
export type SettingsTab = 'general' | 'advanced' | 'system'

/**
 * Message types for user feedback
 */
export type MessageType = 'success' | 'error' | 'info'

// ============================================================================
// API Response Types
// ============================================================================

/**
 * Settings API response
 */
export interface SettingsResponse {
  success: boolean
  data?: Partial<SystemSettings>
  message?: string
}

/**
 * Health check result
 */
export interface HealthCheckResult {
  success: boolean
  status: 'healthy' | 'degraded' | 'unhealthy'
  checks: {
    database: boolean
    cache: boolean
    queue: boolean
    integrations: boolean
  }
  message?: string
}

// ============================================================================
// UI Configuration Types
// ============================================================================

/**
 * Tab configuration
 */
export interface TabConfig {
  key: SettingsTab
  label: string
  icon: Component
}

// ============================================================================
// Form Data Types
// ============================================================================

/**
 * General settings form data
 */
export interface GeneralSettingsFormData {
  systemName: string
  contactEmail: string
  timezone: string
  language: string
}

/**
 * Advanced settings form data
 */
export interface AdvancedSettingsFormData {
  messageQueueSize: number
  messageTimeout: number
  cacheExpiry: number
  sessionExpiry: number
  enableRateLimit: boolean
  enableLogging: boolean
  enableMetrics: boolean
}

// ============================================================================
// Controller State Types
// ============================================================================

/**
 * Controller state interface
 */
export interface SystemSettingsState {
  loading: boolean
  saving: boolean
  testing: boolean
  processing: boolean
  activeTab: SettingsTab
  message: string
  messageType: MessageType
  settings: SystemSettings
}

// ============================================================================
// Event Payload Types
// ============================================================================

/**
 * Save settings event payload
 */
export interface SaveSettingsPayload {
  type: 'general' | 'advanced'
  data: GeneralSettingsFormData | AdvancedSettingsFormData
}

// ============================================================================
// Utility Types
// ============================================================================

/**
 * Timezone display format
 */
export interface TimezoneDisplay {
  value: string
  label: string
  offset: string
}

/**
 * File size formatted
 */
export interface FormattedFileSize {
  value: number
  unit: 'B' | 'KB' | 'MB' | 'GB'
  display: string
}

// ============================================================================
// Controller Injection Types
// ============================================================================

/**
 * Return type of useSystemSettingsController composable
 */
export type SystemSettingsController = ReturnType<typeof useSystemSettingsController>

/**
 * InjectionKey for sharing the settings controller across route children
 */
export const SETTINGS_CONTROLLER_KEY: InjectionKey<SystemSettingsController> = Symbol('settingsController')

// ============================================================================
// Note: All types are already exported individually above
// No need for re-export block
// ============================================================================
