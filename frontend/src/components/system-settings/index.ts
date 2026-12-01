/**
 * System Settings Components
 *
 * Barrel export for all system settings related components
 * Part of SystemSettings.vue refactoring
 */

// Core form components (existing)
export { default as GeneralSettingsForm } from './GeneralSettingsForm.vue'
export { default as AdvancedSettingsForm } from './AdvancedSettingsForm.vue'

// Page wrappers (for nested routes)
export {
  GeneralSettingsPage,
  AdvancedSettingsPage,
  SystemHealthPage
} from './pages'
