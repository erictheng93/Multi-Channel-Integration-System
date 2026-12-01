// Barrel re-export for backward compatibility
// Public handler functions, split into focused modules:
// system-settings.ts — getSystemInfo, getSettings, updateSettings, getMetrics
// system-integrations.ts — getRuntimeIntegrationStatus
// system-database.ts — backupDatabase, getBackups, restoreDatabase
// system-health.ts — healthCheck, getApiStatus

export { getSystemInfo, getSettings, updateSettings, getMetrics } from './system-settings';
export { getRuntimeIntegrationStatus } from './system-integrations';
export { healthCheck, getApiStatus } from './system-health';
