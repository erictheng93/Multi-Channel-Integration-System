// Restore handlers for operations that touch several rows, or whose effect reaches beyond the database.
//
// Service imports inside afterRestore are dynamic on purpose: those modules import
// '@modules/activities' themselves, and a static import would close the cycle.

import { eq } from 'drizzle-orm'
import { assertNotSystemAgent } from '@/constants/system-agent'
import { createDbClient } from '@/db/drizzle-factory'
import { autoReplyRules, autoReplySchedules } from '@/db/schema'
import { revalidateWebSocketAccess } from '@/services/websocket-access-revocation'
import { WebSocketBroadcastService } from '@/services/websocket-broadcast-service'
import type { Bindings } from '@/types'
import { nowISO } from '@/utils/timestamp'
import { AWAITING_EXPRESSION } from '@modules/dashboard/services/awaiting-service'
import { loadRelations, ruleState, scheduleState } from '@modules/auto-reply/services/rule-state'
import {
  announceTeamConversations, readTeamHoldings, returnToTeam, type ReleasedConversation, type ReleasedMember
} from '@modules/teams/services/team-release'
import { isLiveTeam } from '@/utils/live-team'
import { MEMBER_COLUMNS, readMembers, splitMemberKey } from './member-changes'
import type { RestoreHandler } from './restore-registry'

type State = Record<string, unknown>

function need<T>(state: State, key: string): T {
  if (state[key] === undefined || state[key] === null) throw new Error(`previousState.${key} missing`)
  return state[key] as T
}

// ─── Settings: { [key]: stored value, or null when it was not stored } ───────

export const settingsUpdate: RestoreHandler = {
  buildMutation(db, previousState) {
    const entries = Object.entries(previousState)
    if (entries.length === 0) throw new Error('No settings to restore')
    return entries.map(([key, value]) => value === null
      ? db.prepare('DELETE FROM system_settings WHERE key = ?').bind(key)
      : db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
        .bind(key, value, nowISO()))
  },
  async getCurrentState(db, _resourceId, recorded) {
    const keys = Object.keys(recorded)
    const { results } = await db
      .prepare('SELECT key, value FROM system_settings WHERE key IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(keys))
      .all<{ key: string; value: string }>()
    const stored = new Map(results.map(row => [row.key, row.value]))
    return Object.fromEntries(keys.map(key => [key, stored.get(key) ?? null]))
  },
  async afterRestore({ env, previousState }) {
    const { RECALL_WINDOW_SETTING_KEY, invalidateRecallWindowCache } = await import('@/services/recall-window-config')
    if (RECALL_WINDOW_SETTING_KEY in previousState) await invalidateRecallWindowCache(env)
  }
}

// ─── Customer tags: { tagIds }, plus the assignment rows to write back ───────

export interface TagAssignment { tagId: number; assignedBy: string; assignedAt: string | null }

export const customerTagsSet: RestoreHandler = {
  buildMutation(db, previousState) {
    const customerId = need<number>(previousState, 'customerId')
    // A tag deleted since stays deleted, and an assigner deleted since becomes the system actor
    return [
      db.prepare('DELETE FROM customer_tags WHERE customer_id = ?').bind(customerId),
      db.prepare(`INSERT INTO customer_tags (customer_id, tag_id, assigned_by, assigned_at)
                  SELECT ?, t.id, COALESCE((SELECT id FROM agents WHERE id = json_extract(j.value, '$.assignedBy')), 'system'),
                         json_extract(j.value, '$.assignedAt')
                    FROM json_each(?) j JOIN tags t ON t.id = json_extract(j.value, '$.tagId') AND t.deleted_at IS NULL`)
        .bind(customerId, JSON.stringify(need<TagAssignment[]>(previousState, 'assignments')))
    ]
  },
  async getCurrentState(db, resourceId) {
    if (!await db.prepare('SELECT id FROM customers WHERE id = ?').bind(resourceId).first()) return null
    const { results } = await db
      .prepare('SELECT tag_id FROM customer_tags WHERE customer_id = ? ORDER BY tag_id')
      .bind(resourceId)
      .all<{ tag_id: number }>()
    return { tagIds: results.map(row => row.tag_id) }
  },
  async afterRestore({ env, previousState, callerId }) {
    await new WebSocketBroadcastService(env).broadcastCustomerTagEvent({
      customerId: need<number>(previousState, 'customerId'),
      operation: 'set',
      tagIds: need<number[]>(previousState, 'tagIds'),
      changedBy: callerId
    })
  }
}

// ─── Auto-reply ──────────────────────────────────────────────────────────────

export const autoReplyRule: RestoreHandler = {
  buildMutation(db, previousState) {
    const id = need<number>(previousState, 'id')
    const now = nowISO()
    return [
      db.prepare(`UPDATE auto_reply_rules
                     SET name = ?, trigger_type = ?, priority = ?, is_active = ?, allow_push_fallback = ?, deleted_at = ?, updated_at = ?
                   WHERE id = ?`)
        .bind(
          need(previousState, 'name'), need(previousState, 'triggerType'), need(previousState, 'priority'),
          previousState.isActive ? 1 : 0, previousState.allowPushFallback ? 1 : 0, previousState.deletedAt ?? null, now, id
        ),
      db.prepare('DELETE FROM auto_reply_conditions WHERE rule_id = ?').bind(id),
      db.prepare('DELETE FROM auto_reply_actions WHERE rule_id = ?').bind(id),
      db.prepare(`INSERT INTO auto_reply_conditions (rule_id, condition_type, value, case_sensitive, match_mode, created_at)
                  SELECT ?, json_extract(value, '$.conditionType'), json_extract(value, '$.value'),
                         json_extract(value, '$.caseSensitive'), json_extract(value, '$.matchMode'), ? FROM json_each(?)`)
        .bind(id, now, JSON.stringify(need(previousState, 'conditions'))),
      db.prepare(`INSERT INTO auto_reply_actions (rule_id, action_type, content, sort_order, created_at)
                  SELECT ?, json_extract(value, '$.actionType'), json_extract(value, '$.content'),
                         json_extract(value, '$.sortOrder'), ? FROM json_each(?)`)
        .bind(id, now, JSON.stringify(need(previousState, 'actions')))
    ]
  },
  async getCurrentState(db, resourceId) {
    const client = createDbClient(db)
    const [rule] = await client.select().from(autoReplyRules).where(eq(autoReplyRules.id, Number(resourceId))).limit(1)
    return rule ? ruleState(rule, ...await loadRelations(client, rule.id)) : null
  },
  async afterRestore({ env, previousState }) {
    const { invalidateRulesCache } = await import('@modules/auto-reply/services/auto-reply-engine')
    await invalidateRulesCache((previousState.teamId as number | null | undefined) ?? null, env)
  }
}

export const autoReplySchedule: RestoreHandler = {
  buildMutation(db, previousState) {
    const teamId = need<number>(previousState, 'teamId')
    const now = nowISO()
    return [
      db.prepare('DELETE FROM auto_reply_schedules WHERE team_id = ?').bind(teamId),
      db.prepare(`INSERT INTO auto_reply_schedules (team_id, day_of_week, start_time, end_time, timezone, is_active, created_at, updated_at)
                  SELECT ?, json_extract(value, '$.dayOfWeek'), json_extract(value, '$.startTime'), json_extract(value, '$.endTime'),
                         json_extract(value, '$.timezone'), json_extract(value, '$.isActive'), ?, ? FROM json_each(?)`)
        .bind(teamId, now, now, JSON.stringify(need(previousState, 'days')))
    ]
  },
  async getCurrentState(db, resourceId) {
    return scheduleState(
      await createDbClient(db).select().from(autoReplySchedules).where(eq(autoReplySchedules.teamId, Number(resourceId)))
    )
  },
  async afterRestore({ env, previousState }) {
    const { invalidateScheduleCache } = await import('@modules/auto-reply/services/schedule-service')
    await invalidateScheduleCache(need<number>(previousState, 'teamId'), env)
  }
}

// ─── Channels: everything but credentials, which are never recorded ─────────

export const channelUpdate: RestoreHandler = {
  buildMutation(db, previousState) {
    // Activities logged before 2026-12-24 hold the whole metadata; later ones only name and description,
    // merged into what is stored (json_patch drops a key whose value is null)
    const whole = 'configMetadata' in previousState
    const metadata = whole
      ? previousState.configMetadata ?? null
      : JSON.stringify({ name: previousState.name ?? null, description: previousState.description ?? null })
    return db
      .prepare(`UPDATE channel_integrations
                   SET is_active = ?, config = ?, updated_at = ?,
                       config_metadata = ${whole ? '?' : "json_patch(CASE WHEN json_valid(config_metadata) THEN config_metadata ELSE '{}' END, ?)"}
                 WHERE id = ?`)
      .bind(previousState.isActive ? 1 : 0, previousState.config ?? null, nowISO(), metadata, need(previousState, 'id'))
  },
  async getCurrentState(db, resourceId) {
    const row = await db
      .prepare(`SELECT is_active, config, config_metadata,
                       CASE WHEN json_valid(config_metadata) THEN json_extract(config_metadata, '$.name') END AS name,
                       CASE WHEN json_valid(config_metadata) THEN json_extract(config_metadata, '$.description') END AS description
                  FROM channel_integrations WHERE id = ?`)
      .bind(resourceId)
      .first<{ is_active: number; config: string | null; config_metadata: string | null; name: string | null; description: string | null }>()
    return row && {
      isActive: Boolean(row.is_active), config: row.config, configMetadata: row.config_metadata,
      name: row.name, description: row.description
    }
  },
  async afterRestore({ env, previousState }) {
    await env.CACHE.delete(`channel-health:v1:${previousState.id}`)
  }
}

// ─── Members: see member-changes.ts for the shape ────────────────────────────

const agentIdsOf = (state: State) => [...new Set(Object.keys(state).map(key => splitMemberKey(key).agentId))]

/** The events the membership endpoints send, one per team joined or left through the restore. */
async function announceMemberships(env: Bindings, restored: State, replaced: State, changedBy: string) {
  const teamIds = (value: unknown) => ((value ?? []) as Array<{ teamId: number }>).map(team => team.teamId)
  const changes = Object.keys(restored).filter(key => splitMemberKey(key).field === 'teams').flatMap(key => {
    const { agentId } = splitMemberKey(key)
    const now = teamIds(restored[key])
    const before = teamIds(replaced[key])
    return [
      ...now.filter(id => !before.includes(id)).map(teamId => ({ type: 'added' as const, agentId, teamId })),
      ...before.filter(id => !now.includes(id)).map(teamId => ({ type: 'removed' as const, agentId, teamId }))
    ]
  })
  if (changes.length === 0) return

  const [teams, agents] = await env.DB.batch<{ id: number | string; name: string; members: number }>([
    env.DB.prepare(`SELECT t.id, t.name, (SELECT COUNT(*) FROM agent_teams a WHERE a.team_id = t.id) AS members
                      FROM teams t WHERE t.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(changes.map(c => c.teamId))),
    env.DB.prepare('SELECT id, display_name AS name FROM agents WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(changes.map(c => c.agentId)))
  ])
  const service = new WebSocketBroadcastService(env)
  await Promise.all(changes.map(({ type, agentId, teamId }) => {
    const team = teams?.results.find(row => row.id === teamId)
    return team && service.broadcastTeamMemberEvent({
      type: type === 'added' ? 'team_member_added' : 'team_member_removed',
      teamId, teamName: team.name, agentId, agentName: agents?.results.find(row => row.id === agentId)?.name,
      memberCount: team.members, changedBy
    })
  }))
}

export const membersUpdate: RestoreHandler = {
  // The member endpoints refuse this too: it is what keeps the last admin from locking everyone out
  affectsCallerAccess: (previousState, callerId) =>
    `${callerId}:role` in previousState || `${callerId}:isActive` in previousState,

  buildMutation(db, previousState) {
    const agentIds = agentIdsOf(previousState)
    if (agentIds.length === 0) throw new Error('No members to restore')
    assertNotSystemAgent(...agentIds)
    return Object.entries(previousState).flatMap(([key, value]) => {
      const { agentId, field } = splitMemberKey(key)
      if (field === 'teams') {
        return [
          db.prepare('DELETE FROM agent_teams WHERE agent_id = ?').bind(agentId),
          db.prepare(`INSERT INTO agent_teams (agent_id, team_id, role_in_team, is_primary, joined_at)
                      SELECT ?, t.id, json_extract(j.value, '$.roleInTeam'), json_extract(j.value, '$.isPrimary'), json_extract(j.value, '$.joinedAt')
                        FROM json_each(?) j JOIN teams t ON t.id = json_extract(j.value, '$.teamId') AND t.deleted_at IS NULL`)
            .bind(agentId, JSON.stringify(value))
        ]
      }
      const column = MEMBER_COLUMNS[field]
      if (!column) throw new Error(`Unsupported member field: ${field}`)
      return [db.prepare(`UPDATE agents SET ${column} = ?, updated_at = ? WHERE id = ?`).bind(value, nowISO(), agentId)]
    })
  },
  async getCurrentState(db, _resourceId, recorded) {
    const agentIds = agentIdsOf(recorded)
    const state = await readMembers(db, agentIds)
    // A deleted member can only be brought back by restoring the deletion itself
    const restorable = (id: string) =>
      `${id}:role` in state && (!state[`${id}:deletedAt`] || `${id}:deletedAt` in recorded)
    return agentIds.every(restorable) ? state : null
  },
  async blockedBy(db, previousState) {
    const emails = Object.entries(previousState).filter(([key]) => splitMemberKey(key).field === 'email')
    for (const [key, email] of emails) {
      // Members restored together may be swapping addresses back
      const owner = await db.prepare('SELECT id FROM agents WHERE email = ? AND id <> ?')
        .bind(email, splitMemberKey(key).agentId).first<{ id: string }>()
      if (owner && !(`${owner.id}:email` in previousState)) return 'EMAIL_IN_USE'
    }
    return null
  },
  async afterRestore({ env, previousState, replacedState, callerId }) {
    const affected = Object.keys(previousState).map(splitMemberKey)
      .filter(({ field }) => field !== 'displayName' && field !== 'email')
    await Promise.all([...new Set(affected.map(({ agentId }) => agentId))]
      .map(agentId => revalidateWebSocketAccess(env, 'user', agentId)))
    await announceMemberships(env, previousState, replacedState, callerId)
  }
}

// ─── Teams: see team-release.ts for what a deletion releases ─────────────────

export const teamDelete: RestoreHandler = {
  buildMutation(db, previousState) {
    const id = need<number>(previousState, 'id')
    return [
      db.prepare('UPDATE teams SET deleted_at = NULL WHERE id = ?').bind(id),
      ...returnToTeam(db, id, heldMembers(previousState), heldConversations(previousState))
    ]
  },
  getCurrentState: (db, resourceId) => db.prepare('SELECT * FROM teams WHERE id = ?').bind(resourceId).first<State>(),
  async afterRestore({ env, previousState, callerId }) {
    const id = need<number>(previousState, 'id')
    await Promise.all(heldMembers(previousState).map(({ agentId }) => revalidateWebSocketAccess(env, 'user', agentId)))
    const { conversations } = await readTeamHoldings(env.DB, id)
    const returned = new Set(heldConversations(previousState).map(c => c.id))
    await announceTeamConversations(
      env, conversations.filter(c => returned.has(c.id)), { id, name: String(previousState.name), assigned: true }, callerId
    )
  }
}

// Absent from deletions logged before members and conversations were released
const heldMembers = (state: State) => (state.members ?? []) as ReleasedMember[]
const heldConversations = (state: State) => (state.conversations ?? []) as ReleasedConversation[]

/** Undoing a creation records nothing to bring back, so a team in use must be deleted instead. */
export async function teamInUse(db: D1Database, previousState: State): Promise<string | null> {
  const { members, conversations } = await readTeamHoldings(db, need<number>(previousState, 'id'))
  return members.length + conversations.length > 0 ? 'TEAM_IN_USE' : null
}

export async function assignedTeamDeleted(db: D1Database, previousState: State): Promise<string | null> {
  const teamId = previousState.assigned_team_id
  return teamId && !await isLiveTeam(db, teamId) ? 'TEAM_DELETED' : null
}

// ─── Conversations: close / reopen ───────────────────────────────────────────

async function announceStatus({ env, resourceId, callerId }: { env: Parameters<NonNullable<RestoreHandler['afterRestore']>>[0]['env']; resourceId: string; callerId: string }) {
  const row = await env.DB
    .prepare('SELECT status, awaiting_since, unread_floor_at FROM conversations WHERE id = ?')
    .bind(resourceId)
    .first<{ status: string; awaiting_since: string | null; unread_floor_at: string | null }>()
  if (!row) return
  await new WebSocketBroadcastService(env).broadcastConversationEvent({
    type: 'conversation_status_changed',
    conversationId: resourceId,
    userId: callerId,
    data: { status: row.status, timestamp: nowISO(), awaitingSince: row.awaiting_since, unreadFloorAt: row.unread_floor_at },
    priority: 'normal'
  })
}

const currentStatus: RestoreHandler['getCurrentState'] = (db, resourceId) =>
  db.prepare('SELECT status, closed_at FROM conversations WHERE id = ?').bind(resourceId).first<State>()

/** Undo a close: the same columns a reopen within its undo window puts back (conversation-close-service.ts). */
export const conversationClose: RestoreHandler = {
  buildMutation(db, previousState) {
    const id = need(previousState, 'id')
    return [
      db.prepare(`UPDATE conversations
                     SET status = ?, closed_at = NULL,
                         unread_floor_at = CASE WHEN status = 'closed' THEN unread_floor_before_close ELSE unread_floor_at END,
                         unread_floor_before_close = NULL, updated_at = ?
                   WHERE id = ?`).bind(need(previousState, 'status'), nowISO(), id),
      db.prepare(`UPDATE conversations SET awaiting_since = ${AWAITING_EXPRESSION} WHERE id = ?`).bind(id)
    ]
  },
  getCurrentState: currentStatus,
  afterRestore: announceStatus
}

/** Undo a reopen: close it again, settling the wait like any close does. */
export const conversationReopen: RestoreHandler = {
  buildMutation(db, previousState) {
    const now = nowISO()
    return db
      .prepare(`UPDATE conversations
                   SET status = 'closed', closed_at = ?, unread_floor_before_close = unread_floor_at, unread_floor_at = ?,
                       awaiting_since = NULL, updated_at = ?
                 WHERE id = ? AND status <> 'closed'`)
      .bind(now, now, now, need(previousState, 'id'))
  },
  getCurrentState: currentStatus,
  afterRestore: announceStatus
}

// ─── Messages ────────────────────────────────────────────────────────────────

export const messageUpdate: RestoreHandler = {
  buildMutation(db, previousState) {
    return db
      .prepare('UPDATE messages SET content = ?, updated_at = ? WHERE id = ?')
      .bind(need(previousState, 'content'), nowISO(), need(previousState, 'id'))
  },
  // A message recalled since is gone for its readers: there is nothing to restore into
  getCurrentState: (db, resourceId) =>
    db.prepare('SELECT content FROM messages WHERE id = ? AND COALESCE(is_recalled, 0) = 0').bind(resourceId).first<State>(),
  async afterRestore({ env, resourceId, previousState, callerId }) {
    await new WebSocketBroadcastService(env).broadcastMessageEvent({
      type: 'message_updated',
      conversationId: need<string>(previousState, 'conversationId'),
      messageId: resourceId,
      agentId: callerId,
      data: { content: previousState.content, timestamp: nowISO() },
      priority: 'normal'
    })
  }
}
