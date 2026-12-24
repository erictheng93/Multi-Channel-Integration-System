// System settings and management handlers
// getSettings, updateSettings

import { Context } from 'hono'
import type { Bindings } from '@/types'
import {
  successResponse,
  forbiddenResponse,
  badRequestResponse,
  handleApiError
} from '@/utils/api-response'
import { ActivityService, ACTIVITY_ACTIONS, RESOURCE_TYPES } from '@modules/activities'
import { diffChanges } from '@modules/activities/utils/diff-changes'
import { reversibleDetails } from '@modules/activities/utils/reversible'
import { createDbClient } from '@/db/drizzle-factory'
import { systemSettings } from '@/db/schema'
import { nowISO } from '@/utils/timestamp'
import {
  RECALL_WINDOW_ALLOWED_VALUES,
  RECALL_WINDOW_SETTING_KEY,
  isValidRecallWindow,
  invalidateRecallWindowCache
} from '@/services/recall-window-config'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The only keys system_settings may hold. Credentials (channelSecret, accessToken, appSecret, pageToken,
// channelId, appId, pageId) live in the encrypted credential store and never here: an allowlist on both
// read and write keeps a stray row or request from exposing them (or copying them into the activity log).
export const ALLOWED_SETTING_KEYS: ReadonlySet<string> = new Set([
  'general.timezone',
  'integrations.line.status',
  'integrations.facebook.status',
  'advanced.recallWindowSeconds'
])

// Interface for partial settings update - all properties optional
interface SystemSettingsUpdate extends Record<string, unknown> {
  general?: Partial<{
    timezone: string;
  }>;
  integrations?: {
    line?: Partial<{
      channelId: string;
      channelSecret: string;
      accessToken: string;
      status: 'connected' | 'disconnected' | 'error';
    }>;
    facebook?: Partial<{
      appId: string;
      appSecret: string;
      pageId: string;
      pageToken: string;
      status: 'connected' | 'disconnected' | 'error';
    }>;
  };
  advanced?: Partial<{
    recallWindowSeconds: number;
  }>;
}

// Interface for getSettings response - excludes sensitive credentials
interface SystemSettingsResponse extends Record<string, unknown> {
  general?: {
    timezone: string;
  };
  integrations?: {
    line?: {
      status: 'connected' | 'disconnected' | 'error';
    };
    facebook?: {
      status: 'connected' | 'disconnected' | 'error';
    };
  };
  advanced?: {
    recallWindowSeconds: number;
  };
}

// Get system settings
export const getSettings = async (c: Context<{ Bindings: Bindings }>) => {
  try {
    const drizzleDb = createDbClient(c.env.DB)

    const settingsResult = await drizzleDb
      .select({
        key: systemSettings.key,
        value: systemSettings.value
      })
      .from(systemSettings)

    const settings: SystemSettingsResponse = {
      general: {
        timezone: 'Asia/Taipei'
      },
      integrations: {
        line: {
          status: 'disconnected'
        },
        facebook: {
          status: 'disconnected'
        }
      },
      advanced: {
        recallWindowSeconds: 0
      }
    }

    // Override with database settings
    settingsResult.filter(row => ALLOWED_SETTING_KEYS.has(row.key)).forEach(row => {
      const keys = row.key.split('.')
      let current: Record<string, unknown> = settings

      for (let i = 0; i < keys.length - 1; i++) {
        const key = keys[i];
        if (key && !isRecord(current[key])) current[key] = {}
        if (key && isRecord(current[key])) current = current[key]
      }

      const lastKey = keys[keys.length - 1]
      if (lastKey) {
        try {
          current[lastKey] = JSON.parse(row.value)
        } catch {
          current[lastKey] = row.value
        }
      }
    })

    return successResponse(c, settings, 'Settings retrieved successfully')
  } catch (error) {
    return handleApiError(error, c)
  }
}

// Update system settings
export const updateSettings = async (c: Context<{ Bindings: Bindings }>) => {
  try {
    const payload = c.get('jwtPayload')
    if (!payload || c.get('user')?.role !== 'admin') {
      return forbiddenResponse(c, 'Admin role required')
    }

    const drizzleDb = createDbClient(c.env.DB)
    const settings = await c.req.json<SystemSettingsUpdate>()

    // Recall window: only a fixed set of durations is allowed (0 = disabled)
    if (settings.advanced && 'recallWindowSeconds' in settings.advanced) {
      if (!isValidRecallWindow(settings.advanced.recallWindowSeconds)) {
        return badRequestResponse(
          c,
          `recallWindowSeconds must be one of: ${RECALL_WINDOW_ALLOWED_VALUES.join(', ')}`
        )
      }
    }

    // Flatten settings for database storage
    const flattenSettings = (obj: Record<string, unknown>, prefix = ''): Array<{ key: string; value: string }> => {
      const result: Array<{ key: string; value: string }> = []

      for (const [key, value] of Object.entries(obj)) {
        const fullKey = prefix ? `${prefix}.${key}` : key

        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
          result.push(...flattenSettings(value as Record<string, unknown>, fullKey))
        } else {
          result.push({
            key: fullKey,
            value: typeof value === 'string' ? value : JSON.stringify(value)
          })
        }
      }

      return result
    }

    const flatSettings = flattenSettings(settings)

    if (flatSettings.length === 0) {
      return successResponse(c, null, 'No settings to update')
    }

    // Names only in the error: never echo a submitted value, it may be a secret
    const rejectedKeys = flatSettings.map(({ key }) => key).filter(key => !ALLOWED_SETTING_KEYS.has(key))
    if (rejectedKeys.length > 0) {
      return badRequestResponse(c, `Settings not allowed here (credentials are stored separately): ${rejectedKeys.join(', ')}`)
    }

    // One batch is one transaction, so the values read are the ones these writes replace even when
    // another admin saves at the same time
    const [storedRows] = await drizzleDb.batch([
      drizzleDb.select().from(systemSettings),
      ...flatSettings.map(({ key, value }) => drizzleDb
        .insert(systemSettings)
        .values({ key, value, updatedAt: nowISO() })
        .onConflictDoUpdate({ target: systemSettings.key, set: { value, updatedAt: nowISO() } }))
    ])

    // Only the submitted (allowlisted) keys are looked up here, so no other stored row can reach the log
    const stored = new Map(storedRows.map(({ key, value }) => [key, value]))
    const changed = flatSettings.filter(({ key, value }) => stored.get(key) !== value)
    const previous = Object.fromEntries(changed.map(({ key }) => [key, stored.get(key) ?? null]))
    const updated = Object.fromEntries(changed.map(({ key, value }) => [key, value]))

    // Bust the KV cache so the new recall window takes effect on the next send
    if (flatSettings.some(({ key }) => key === RECALL_WINDOW_SETTING_KEY)) {
      await invalidateRecallWindowCache(c.env)
    }

    // Log settings update activity
    if (changed.length > 0) {
      const activityService = new ActivityService(c.env.DB);
      await activityService.logActivity({
        userId: payload.userId.toString(),
        userName: payload.username || 'Admin',
        userRole: c.get('user')?.role ?? 'admin',
        action: ACTIVITY_ACTIONS.SETTINGS_UPDATE,
        resourceType: RESOURCE_TYPES.SYSTEM,
        resourceId: 'settings',
        details: {
          changes: diffChanges(previous, updated),
          settingsCount: changed.length,
          ...reversibleDetails({ restoreHandler: 'settings.update', previousState: previous, newState: updated })
        },
        ipAddress: c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For'),
        userAgent: c.req.header('User-Agent')
      });
    }

    return successResponse(c, null, 'Settings updated successfully')
  } catch (error) {
    return handleApiError(error, c)
  }
}
