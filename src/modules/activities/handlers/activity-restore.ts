// Activities Module - Restore Handler

import { Hono } from 'hono'
import type { Context } from 'hono'
import type { Bindings } from '@/types'
import { ACTIVITY_ACTIONS } from '@modules/activities/constants/actions'
import { ActivityCapture } from '@modules/activities/services/ActivityCapture'
import { diffStates } from '@modules/activities/services/conflict-detector'
import { RestoreRegistry, type RestoreHandler } from '@modules/activities/services/restore-registry'
import { WebSocketBroadcastService } from '@/services/websocket-broadcast-service'
import { createContextLogger } from '@/utils/logger'
import { nowISO } from '@/utils/timestamp'

const log = createContextLogger('ActivityRestore')

const handler = new Hono<{ Bindings: Bindings }>()

interface ActivityRow {
  id: number
  user_id: string
  user_name?: string
  user_role?: string
  action: string
  resource_type: string
  resource_id: string | null
  details: string | null
}

interface RestoreCaller {
  id: string
  role: string
  name?: string
}

const RESTORE_ACTION_BY_RESOURCE: Record<string, string> = {
  auto_reply: ACTIVITY_ACTIONS.AUTO_REPLY_RESTORE,
  conversation: ACTIVITY_ACTIONS.CONVERSATION_RESTORE,
  customer: ACTIVITY_ACTIONS.CUSTOMER_RESTORE,
  delayed_message: ACTIVITY_ACTIONS.DELAYED_MESSAGE_RESTORE,
  integration: ACTIVITY_ACTIONS.INTEGRATION_RESTORE,
  message: ACTIVITY_ACTIONS.MESSAGE_RESTORE,
  system: ACTIVITY_ACTIONS.SETTINGS_RESTORE,
  tag: ACTIVITY_ACTIONS.TAG_RESTORE,
  team: ACTIVITY_ACTIONS.TEAM_RESTORE,
  team_member: ACTIVITY_ACTIONS.TEAM_MEMBER_RESTORE,
  user: ACTIVITY_ACTIONS.USER_RESTORE
}

function parseDetails(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'string') return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

function readCaller(c: Context<{ Bindings: Bindings }>): RestoreCaller | null {
  const jwtUser = c.get('user' as never) as
    | { id?: string; role?: string; displayName?: string; name?: string }
    | undefined
  if (jwtUser?.id && jwtUser.role) {
    return { id: jwtUser.id, role: jwtUser.role, name: jwtUser.displayName ?? jwtUser.name }
  }

  // Test-only identity shim: never honoured outside ENVIRONMENT=test (route is also behind jwtAuth)
  if (c.env?.ENVIRONMENT !== 'test') return null
  const testUserHeader = c.req.header('X-Test-User')
  if (!testUserHeader) return null
  try {
    const parsed = JSON.parse(testUserHeader)
    if (parsed?.id && parsed?.role) {
      return { id: parsed.id, role: parsed.role, name: parsed.name ?? parsed.displayName }
    }
  } catch {
    return null
  }
  return null
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

/** Send the same events the original operation sends, so open clients and socket access follow the restore. */
async function announceRestore(
  env: Bindings,
  row: ActivityRow,
  caller: RestoreCaller,
  replacedState: Record<string, unknown>,
  previousState: Record<string, unknown>,
  restoreHandler: RestoreHandler,
  restoredByActivityId: number | null
): Promise<void> {
  const service = new WebSocketBroadcastService(env)
  const resourceId = String(row.resource_id)

  try {
    await restoreHandler.afterRestore?.({ env, resourceId, previousState, replacedState, callerId: caller.id })
  } catch (error) {
    // The restore is committed: clients must still hear about it below
    log.warn('Restore follow-up failed', { activityId: row.id, error: error instanceof Error ? error.message : String(error) })
  }

  if (row.resource_type === 'conversation' && !restoreHandler.afterRestore) {
    const restored = await env.DB
      .prepare(`SELECT c.status, c.assigned_team_id, t.name AS team_name
                  FROM conversations c LEFT JOIN teams t ON t.id = c.assigned_team_id
                 WHERE c.id = ?`)
      .bind(resourceId)
      .first<{ status: string; assigned_team_id: number | null; team_name: string | null }>()
    if (restored) {
      const teamId = restored.assigned_team_id
      // Also re-checks who may keep a socket open on this conversation
      await service.broadcastConversationEvent({
        type: teamId ? 'conversation_assigned' : 'conversation_unassigned',
        conversationId: resourceId,
        userId: caller.id,
        data: {
          status: restored.status,
          ...(teamId
            ? { assignedTeamId: teamId, assignedTeamName: restored.team_name }
            : { previousTeamId: replacedState.assigned_team_id }),
          timestamp: nowISO()
        }
      })
    }
  }

  if (row.resource_type === 'customer' && !restoreHandler.afterRestore) {
    const restored = await env.DB
      .prepare('SELECT id, custom_name, display_name FROM customers WHERE id = ?')
      .bind(resourceId)
      .first<{ id: number; custom_name: string | null; display_name: string | null }>()
    if (restored) {
      await service.broadcastCustomerUpdatedEvent({
        customerId: restored.id,
        customName: restored.custom_name,
        platformName: restored.display_name
      })
    }
  }

  await service.broadcastResourceRestoredEvent({
    resourceType: row.resource_type,
    resourceId,
    restoredBy: caller.id,
    restoredByActivityId
  })
}

handler.post('/', async (c) => {
  const idParam = c.req.param('id')
  const id = Number(idParam)
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ success: false, error: 'Invalid activity id' }, 400)
  }

  const row = await c.env.DB
    .prepare('SELECT * FROM activities WHERE id = ?')
    .bind(id)
    .first<ActivityRow>()

  if (!row) {
    return c.json({ success: false, error: 'Activity not found' }, 404)
  }

  const details = parseDetails(row.details)
  if (details.reversible !== true) {
    return c.json(
      { success: false, error: 'Activity is not reversible', code: 'NOT_REVERSIBLE' },
      422
    )
  }

  const restoredByActivityId = details.restoredByActivityId
  if (restoredByActivityId !== null && restoredByActivityId !== undefined) {
    if (restoredByActivityId === -1) {
      return c.json(
        { success: false, error: 'Restore in progress', code: 'RESTORE_IN_PROGRESS', retryAfterMs: 2000 },
        409
      )
    }
    return c.json(
      {
        success: false,
        error: 'Activity already restored',
        code: 'ALREADY_RESTORED',
        restoredByActivityId
      },
      409
    )
  }

  const caller = readCaller(c)
  if (!caller) {
    return c.json({ success: false, error: 'Unauthenticated' }, 401)
  }

  const restorePolicy = asRecord(details.restorePolicy)
  // Authorize on the CURRENT role only: authorship at write time says nothing about
  // whether the caller may still perform the underlying (admin/lead-only) mutation.
  if (caller.role !== 'admin') {
    return c.json({ success: false, error: 'Forbidden' }, 403)
  }

  const expiresAt = typeof restorePolicy.expiresAt === 'string'
    ? new Date(restorePolicy.expiresAt).getTime()
    : NaN
  if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt) {
    return c.json({ success: false, error: 'Restore window expired', code: 'RESTORE_EXPIRED' }, 410)
  }

  if (!row.resource_id) {
    return c.json({ success: false, error: 'Activity has no resource id', code: 'MISSING_RESOURCE_ID' }, 422)
  }

  const restoreHandlerKey = typeof details.restoreHandler === 'string' ? details.restoreHandler : ''
  const restoreHandler = RestoreRegistry[restoreHandlerKey]
  if (!restoreHandler) {
    return c.json({ success: false, error: 'Restore handler not found', code: 'RESTORE_HANDLER_NOT_FOUND' }, 422)
  }

  const previousState = asRecord(details.previousState)
  const newState = asRecord(details.newState)

  if (restoreHandler.affectsCallerAccess?.(previousState, caller.id)) {
    return c.json({ success: false, error: 'Cannot restore your own role or status', code: 'CANNOT_RESTORE_SELF' }, 403)
  }

  let currentState = await restoreHandler.getCurrentState(c.env.DB, row.resource_id, newState)
  if (!currentState) {
    if (restoreHandler.allowMissingCurrentState) {
      currentState = newState
    } else {
      return c.json({ success: false, error: 'Resource no longer exists', code: 'RESOURCE_NOT_FOUND' }, 422)
    }
  }

  let force = false
  try {
    const body = await c.req.json<{ force?: unknown }>()
    force = body?.force === true
  } catch {
    force = false
  }

  const midChanges = diffStates(currentState, newState, previousState)
  if (midChanges.length > 0 && !force) {
    return c.json(
      {
        success: false,
        error: 'Conflict detected',
        code: 'RESTORE_CONFLICT',
        data: { midChanges }
      },
      409
    )
  }

  const blockedBy = await restoreHandler.blockedBy?.(c.env.DB, previousState)
  if (blockedBy) {
    return c.json({ success: false, error: 'Recorded state is no longer available', code: blockedBy }, 422)
  }

  const restoreAction = RESTORE_ACTION_BY_RESOURCE[row.resource_type]
  if (!restoreAction) {
    return c.json(
      {
        success: false,
        error: `Unsupported resourceType: ${row.resource_type}`,
        code: 'UNSUPPORTED_RESOURCE_TYPE'
      },
      422
    )
  }

  // Built before the slot is claimed: a recorded state that cannot be applied must not hold the slot
  let mutations: D1PreparedStatement[]
  try {
    mutations = [restoreHandler.buildMutation(c.env.DB, previousState)].flat()
  } catch (error) {
    log.error('Recorded state cannot be restored', { activityId: id }, error as Error)
    return c.json(
      { success: false, error: 'Recorded state cannot be restored', code: 'INVALID_RESTORE_STATE' },
      422
    )
  }

  const casResult = await c.env.DB
    .prepare(`
      UPDATE activities
         SET details = json_set(details, '$.restoredByActivityId', -1)
       WHERE id = ?
         AND json_extract(details, '$.restoredByActivityId') IS NULL
    `)
    .bind(id)
    .run()

  if (casResult.meta?.changes !== 1) {
    const winner = await c.env.DB
      .prepare('SELECT details FROM activities WHERE id = ?')
      .bind(id)
      .first<{ details: string | null }>()
    const winnerDetails = parseDetails(winner?.details)
    const winnerId = winnerDetails.restoredByActivityId
    if (winnerId === -1) {
      return c.json(
        { success: false, error: 'Restore in progress', code: 'RESTORE_IN_PROGRESS', retryAfterMs: 2000 },
        409
      )
    }
    return c.json(
      {
        success: false,
        error: 'Activity already restored',
        code: 'ALREADY_RESTORED',
        restoredByActivityId: winnerId
      },
      409
    )
  }

  const capture = new ActivityCapture(c.env.DB)
  const restoreLogStmt = capture.buildIrreversibleLog({
    userId: caller.id,
    userName: caller.name ?? caller.id,
    userRole: caller.role,
    action: restoreAction,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    ipAddress: c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For') ?? undefined,
    userAgent: c.req.header('User-Agent') ?? undefined,
    reason: '還原本身不能再還原',
    details: {
      restoredActivityId: row.id,
      force
    }
  })

  let newRestoreLogId: number | null = null
  try {
    const batchResult = await c.env.DB.batch([
      ...mutations,
      restoreLogStmt,
      // Same transaction as the restore, directly after the log INSERT whose row id it records
      c.env.DB
        .prepare("UPDATE activities SET details = json_set(details, '$.restoredByActivityId', last_insert_rowid()) WHERE id = ?")
        .bind(id)
    ])
    const logResult = batchResult[mutations.length] as D1Result | undefined
    const rowId = logResult?.meta?.last_row_id
    newRestoreLogId = typeof rowId === 'number' ? rowId : null
  } catch (error) {
    await c.env.DB
      .prepare("UPDATE activities SET details = json_set(details, '$.restoredByActivityId', NULL) WHERE id = ?")
      .bind(id)
      .run()
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Restore batch failed',
        code: 'BATCH_FAILED'
      },
      500
    )
  }

  try {
    await announceRestore(c.env, row, caller, currentState, previousState, restoreHandler, newRestoreLogId)
  } catch (error) {
    // The restore is already committed: a failed announcement must not fail it
    log.warn('Restore broadcast failed', { activityId: id, error: error instanceof Error ? error.message : String(error) })
  }

  return c.json({
    success: true,
    data: {
      restoredActivityId: id,
      restoredByActivityId: newRestoreLogId
    }
  }, 200)
})

export default handler
