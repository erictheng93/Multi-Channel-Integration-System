// Barrel re-export for backward compatibility
// Public handler functions, split into focused modules:
// system-settings.ts — getSettings, updateSettings
// system-integrations.ts — getRuntimeIntegrationStatus
// system-database.ts — backupDatabase, getBackups, restoreDatabase
// system-health.ts — getApiStatus

export { getSettings, updateSettings } from './system-settings';
export { getRuntimeIntegrationStatus } from './system-integrations';
export { getApiStatus } from './system-health';
