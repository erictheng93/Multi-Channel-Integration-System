// Failed sign-ins in the activity log. Anyone can trigger one without signing in, so entries are bounded:
// one per account and address every 15 minutes, with a count.

import { SYSTEM_AGENT_ID } from '@/constants/system-agent'
import { createContextLogger } from '@/utils/logger'
import { nowISO } from '@/utils/timestamp'
import { ACTIVITY_ACTIONS } from '@modules/activities/constants/actions'
import { RESOURCE_TYPES } from '@modules/activities/constants/resources'

const log = createContextLogger('LoginFailureLog')

const WINDOW_MS = 15 * 60 * 1000
/**
 * shortcut: attempts on unknown accounts from further addresses are dropped once this many entries exist in the
 * window (real accounts are bounded by the per-account login ceiling instead); raise it if that hides an attack.
 */
const MAX_UNKNOWN_ENTRIES = 50
const MAX_USER_AGENT = 300

const REASONS: Record<string, string> = {
  wrong_password: '密碼錯誤',
  disabled: '帳號已停用',
  not_found: '帳號不存在'
}

export async function logLoginFailure(
  db: D1Database,
  attempt: { email: string; status: string | undefined; ip: string; userAgent: string | undefined }
): Promise<void> {
  try {
    // An unknown email is not stored: people type their password into that field by mistake
    const account = await db.prepare('SELECT id, display_name AS name FROM agents WHERE email = ? AND id <> ?')
      .bind(attempt.email, SYSTEM_AGENT_ID).first<{ id: string; name: string | null }>()
    const accountId = account?.id ?? null
    const now = nowISO()
    const since = new Date(Date.parse(now) - WINDOW_MS).toISOString()
    const action = ACTIVITY_ACTIONS.USER_LOGIN_FAILED
    const same = 'action = ? AND created_at > ? AND ip_address = ? AND resource_id IS ?'

    // One transaction: attempts that arrive together share the entry instead of each adding one
    await db.batch([
      db.prepare(`INSERT INTO activities (user_id, user_name, user_role, action, resource_type, resource_id, details, ip_address, user_agent, created_at)
                  SELECT ?, 'System', 'system', ?, ?, ?, ?, ?, ?, ?
                   WHERE NOT EXISTS (SELECT 1 FROM activities WHERE ${same})
                     AND (? IS NOT NULL OR (SELECT COUNT(*) FROM activities WHERE action = ? AND created_at > ? AND resource_id IS NULL) < ?)`)
        .bind(
          SYSTEM_AGENT_ID, action, RESOURCE_TYPES.USER, accountId,
          JSON.stringify({
            ...(account && { targetName: account.name || account.id }),
            reason: REASONS[attempt.status ?? ''] ?? attempt.status,
            failureCount: 0
          }),
          attempt.ip, attempt.userAgent?.slice(0, MAX_USER_AGENT) ?? null, now,
          action, since, attempt.ip, accountId,
          accountId, action, since, MAX_UNKNOWN_ENTRIES
        ),
      db.prepare(`UPDATE activities
                     SET details = json_set(details, '$.failureCount', json_extract(details, '$.failureCount') + 1, '$.lastAttemptAt', ?)
                   WHERE id = (SELECT MAX(id) FROM activities WHERE ${same})`)
        .bind(now, action, since, attempt.ip, accountId)
    ])
  } catch (error) {
    log.error('Failed to log a failed sign-in', {}, error as Error)
  }
}
