// src/modules/auto-reply/handlers/auto-reply-rules.ts
// CRUD handler for auto-reply rules management

import { Hono, type Context } from 'hono';
import type { Bindings } from '@/types';
import { jwtAuth, requireAdmin } from '@/middleware/auth';
import { createDbClient, type Database } from '@/db/drizzle-factory';
import { autoReplyRules, autoReplyConditions, autoReplyActions } from '@/db/schema';
import { eq, and, count, isNull, inArray, sql, type SQL } from 'drizzle-orm';
import { invalidateRulesCache } from '../services/auto-reply-engine';
import { loadRelations, ruleState } from '../services/rule-state';
import {
  badRequestResponse,
  notFoundResponse,
  handleApiError,
} from '@/utils/api-response';
import { nowISO } from '@/utils/timestamp';
import { ActivityService, ACTIVITY_ACTIONS, RESOURCE_TYPES } from '@modules/activities';
import { activityMeta } from '@modules/activities/utils/activity-meta';
import { diffChanges } from '@modules/activities/utils/diff-changes';
import { reversibleDetails } from '@modules/activities/utils/reversible';
import type { CreateRuleRequest, UpdateRuleRequest, TriggerType, ConditionType, ActionType } from '../types';
import {
  autoReplyContracts,
  type ActionType as SharedActionType,
  type AutoReplyAction as SharedAutoReplyAction,
  type AutoReplyCondition as SharedAutoReplyCondition,
  type AutoReplyRule as SharedAutoReplyRule,
  type ConditionType as SharedConditionType,
  type MatchMode as SharedMatchMode,
  type TriggerType as SharedTriggerType,
} from '@shared/api-contracts';
import { contractJson } from '@/utils/api-contract-response';

const autoReplyRulesHandler = new Hono<{ Bindings: Bindings }>();

type AutoReplyRuleRow = typeof autoReplyRules.$inferSelect;
type AutoReplyConditionRow = typeof autoReplyConditions.$inferSelect;
type AutoReplyActionRow = typeof autoReplyActions.$inferSelect;

function toContractCondition(condition: AutoReplyConditionRow): SharedAutoReplyCondition {
  return {
    id: condition.id,
    conditionType: condition.conditionType as SharedConditionType,
    value: condition.value,
    caseSensitive: condition.caseSensitive ?? false,
    matchMode: (condition.matchMode || 'any') as SharedMatchMode,
  };
}

function toContractAction(action: AutoReplyActionRow): SharedAutoReplyAction {
  return {
    id: action.id,
    actionType: action.actionType as SharedActionType,
    content: action.content,
    sortOrder: action.sortOrder ?? 0,
  };
}

function toContractRule(
  rule: AutoReplyRuleRow,
  conditions: AutoReplyConditionRow[],
  actions: AutoReplyActionRow[]
): SharedAutoReplyRule {
  return {
    ...rule,
    triggerType: rule.triggerType as SharedTriggerType,
    isActive: rule.isActive ?? true,
    allowPushFallback: rule.allowPushFallback ?? false,
    conditions: conditions.map(toContractCondition),
    actions: actions.map(toContractAction),
  };
}

type RuleState = ReturnType<typeof ruleState>;

/** The activity for a rule that went from one state to the other; restoring it puts `previous` back. */
function ruleActivity(c: Context, rule: AutoReplyRuleRow, previous: RuleState, current: RuleState) {
  return {
    ...activityMeta(c),
    resourceType: RESOURCE_TYPES.AUTO_REPLY,
    resourceId: String(rule.id),
    details: {
      ruleName: rule.name, teamId: rule.teamId, triggerType: rule.triggerType,
      ...reversibleDetails({
        restoreHandler: 'auto_reply.rule',
        previousState: { id: rule.id, teamId: rule.teamId, ...previous },
        newState: current,
      }),
    },
  };
}

function insertRuleRelations(db: Database, body: UpdateRuleRequest, ruleId: number | SQL, now: string) {
  const writes = []
  if (body.conditions?.length) {
    writes.push(db.insert(autoReplyConditions).values(body.conditions.map(cond => ({
      ruleId, conditionType: cond.conditionType, value: cond.value,
      caseSensitive: cond.caseSensitive ?? false, matchMode: cond.matchMode || 'any', createdAt: now,
    }))))
  }
  if (body.actions?.length) {
    writes.push(db.insert(autoReplyActions).values(body.actions.map((act, i) => ({
      ruleId, actionType: act.actionType, content: act.content, sortOrder: act.sortOrder ?? i, createdAt: now,
    }))))
  }
  return writes
}

// Apply JWT auth to all endpoints
autoReplyRulesHandler.use('/*', jwtAuth);
// Writes are admin-only (global rules reply to every team; matches frontend requiresAdmin).
// requireAdmin checks the D1-reloaded user role, not the raw JWT claim.
autoReplyRulesHandler.on(['POST', 'PUT', 'DELETE'], '/*', requireAdmin());

// ==================== List rules ====================
autoReplyRulesHandler.get('/', async (c) => {
  try {
    const drizzleDb = createDbClient(c.env.DB);
    const payload = c.get('jwtPayload');
    const scope = c.req.query('scope'); // 'global' | undefined

    // For global scope, no teamId needed
    const teamId = scope === 'global'
      ? null
      : (parseInt(c.req.query('teamId') || '') || c.get('contextTeamId') || payload?.primaryTeamId);

    if (scope !== 'global' && !teamId) {
      return badRequestResponse(c, 'teamId is required (or use scope=global)');
    }
    const reader = c.get('user');
    if (teamId && reader.role !== 'admin' && !reader.allowedTeamIds?.includes(teamId)) {
      return c.json({ success: false, error: 'Forbidden' }, 403);
    }

    const page = Math.max(1, parseInt(c.req.query('page') || '1'));
    const pageSize = Math.min(parseInt(c.req.query('pageSize') || '50'), 100);
    const offset = (page - 1) * pageSize;

    // Build WHERE clause based on scope
    const whereCondition = scope === 'global'
      ? and(isNull(autoReplyRules.teamId), isNull(autoReplyRules.deletedAt))
      : and(eq(autoReplyRules.teamId, teamId!), isNull(autoReplyRules.deletedAt));

    // Get rules
    const rules = await drizzleDb
      .select()
      .from(autoReplyRules)
      .where(whereCondition)
      .orderBy(autoReplyRules.priority)
      .limit(pageSize)
      .offset(offset);

    // Get total count
    const [{ total }] = await drizzleDb
      .select({ total: count() })
      .from(autoReplyRules)
      .where(whereCondition)

    // Load conditions and actions only for the current page's rules
    const ruleIds = rules.map((r) => r.id);
    const [conditions, actions] = ruleIds.length > 0
      ? await Promise.all([
          drizzleDb.select().from(autoReplyConditions).where(inArray(autoReplyConditions.ruleId, ruleIds)),
          drizzleDb.select().from(autoReplyActions).where(inArray(autoReplyActions.ruleId, ruleIds)),
        ])
      : [[], []];

    const result = rules.map((rule) => toContractRule(
      rule,
      conditions.filter((c) => c.ruleId === rule.id),
      actions
        .filter((a) => a.ruleId === rule.id)
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    ));

    return contractJson(c, autoReplyContracts.getRules, {
      success: true,
      data: {
        items: result,
        page,
        limit: pageSize,
        total,
      },
      message: 'Rules retrieved successfully',
    });
  } catch (error) {
    return handleApiError(error, c);
  }
});

// ==================== Create rule ====================
autoReplyRulesHandler.post('/', async (c) => {
  try {
    const drizzleDb = createDbClient(c.env.DB);
    const payload = c.get('jwtPayload');
    const body = await c.req.json<CreateRuleRequest>();

    if (!body.name?.trim()) {
      return badRequestResponse(c, 'Rule name is required');
    }

    const validTriggerTypes: TriggerType[] = ['welcome', 'keyword', 'off_hours', 'fallback'];
    if (!validTriggerTypes.includes(body.triggerType)) {
      return badRequestResponse(c, `Invalid triggerType. Must be one of: ${validTriggerTypes.join(', ')}`);
    }

    const scope = c.req.query('scope'); // 'global' | undefined
    const resolvedTeamId: number | null = scope === 'global'
      ? null
      : (parseInt(c.req.query('teamId') || '') || c.get('contextTeamId') || payload?.primaryTeamId || null);

    if (scope !== 'global' && resolvedTeamId === null) {
      return badRequestResponse(c, 'teamId is required (or use scope=global)');
    }

    const now = nowISO();

    const validConditions: ConditionType[] = ['exact', 'contains', 'regex', 'message_type']
    for (const cond of body.conditions ?? []) {
      if (!validConditions.includes(cond.conditionType)) {
        return badRequestResponse(c, `Invalid conditionType: ${cond.conditionType}`)
      }
    }
    const validActions: ActionType[] = ['reply_text', 'reply_image', 'reply_flex']
    for (const act of body.actions ?? []) {
      if (!validActions.includes(act.actionType)) {
        return badRequestResponse(c, `Invalid actionType: ${act.actionType}`)
      }
    }

    const insertRule = drizzleDb
      .insert(autoReplyRules)
      .values({
        teamId: resolvedTeamId,
        name: body.name.trim(),
        triggerType: body.triggerType,
        priority: body.priority ?? 100,
        isActive: body.isActive ?? true,
        allowPushFallback: body.allowPushFallback ?? false,
        createdBy: payload?.userId?.toString() || null,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    // SQLite normally inserts max(id)+1. At rowid exhaustion it picks a random hole;
    // return NULL then so the child's NOT NULL constraint rolls back the whole batch.
    const newRuleId = sql`(select nullif(max(id), 9223372036854775807) from ${autoReplyRules})`
    const [[rule]] = await drizzleDb.batch([insertRule, ...insertRuleRelations(drizzleDb, body, newRuleId, now)])

    // Invalidate KV cache
    await invalidateRulesCache(resolvedTeamId, c.env);

    // Re-fetch with relations
    const [conditions, actions] = await loadRelations(drizzleDb, rule.id);

    // Undoing a creation retires the rule, like deleting it does
    const created = ruleState(rule, conditions, actions);
    await new ActivityService(c.env.DB).logActivity({
      ...ruleActivity(c, rule, { ...created, isActive: false, deletedAt: now }, created),
      action: ACTIVITY_ACTIONS.AUTO_REPLY_RULE_CREATE,
    });

    return contractJson(
      c,
      autoReplyContracts.createRule,
      {
        success: true,
        data: toContractRule(rule, conditions, actions),
        message: 'Rule created successfully',
      },
      201
    );
  } catch (error) {
    if (error instanceof SyntaxError) {
      return badRequestResponse(c, 'Invalid JSON');
    }
    return handleApiError(error, c);
  }
});

// ==================== Update rule ====================
autoReplyRulesHandler.put('/:id', async (c) => {
  try {
    const drizzleDb = createDbClient(c.env.DB);
    const ruleId = parseInt(c.req.param('id'));

    if (isNaN(ruleId)) {
      return badRequestResponse(c, 'Invalid rule ID');
    }

    // Check rule exists
    const existing = await drizzleDb
      .select()
      .from(autoReplyRules)
      .where(and(eq(autoReplyRules.id, ruleId), isNull(autoReplyRules.deletedAt)))
      .get();

    if (!existing) {
      return notFoundResponse(c, 'Rule');
    }

    const body = await c.req.json<UpdateRuleRequest>();
    if (body.conditions !== undefined && !Array.isArray(body.conditions)) {
      return badRequestResponse(c, 'conditions must be an array')
    }
    if (body.actions !== undefined && !Array.isArray(body.actions)) {
      return badRequestResponse(c, 'actions must be an array')
    }
    const [oldConditions, oldActions] = await loadRelations(drizzleDb, ruleId);
    const now = nowISO();

    // Update rule fields
    const updateFields: Record<string, unknown> = { updatedAt: now };
    if (body.name !== undefined) updateFields.name = body.name.trim();
    if (body.triggerType !== undefined) updateFields.triggerType = body.triggerType;
    if (body.priority !== undefined) updateFields.priority = body.priority;
    if (body.isActive !== undefined) updateFields.isActive = body.isActive;
    if (body.allowPushFallback !== undefined) updateFields.allowPushFallback = body.allowPushFallback;

    const deletes = []
    if (body.conditions !== undefined) {
      deletes.push(drizzleDb.delete(autoReplyConditions).where(eq(autoReplyConditions.ruleId, ruleId)))
    }
    if (body.actions !== undefined) {
      deletes.push(drizzleDb.delete(autoReplyActions).where(eq(autoReplyActions.ruleId, ruleId)))
    }
    await drizzleDb.batch([
      drizzleDb.update(autoReplyRules).set(updateFields).where(eq(autoReplyRules.id, ruleId)),
      ...deletes,
      ...insertRuleRelations(drizzleDb, body, ruleId, now),
    ])

    // Invalidate KV cache
    await invalidateRulesCache(existing.teamId, c.env);

    // Re-fetch updated rule
    const updated = await drizzleDb
      .select()
      .from(autoReplyRules)
      .where(eq(autoReplyRules.id, ruleId))
      .get();

    const [conditions, actions] = await loadRelations(drizzleDb, ruleId);

    if (!updated) {
      return notFoundResponse(c, 'Rule');
    }

    const previous = ruleState(existing, oldConditions, oldActions);
    const current = ruleState(updated, conditions, actions);
    const changes = diffChanges(previous, current);
    if (changes.length > 0) {
      const activity = ruleActivity(c, updated, previous, current);
      await new ActivityService(c.env.DB).logActivity({
        ...activity,
        action: ACTIVITY_ACTIONS.AUTO_REPLY_RULE_UPDATE,
        details: { ...activity.details, changes },
      });
    }

    return contractJson(c, autoReplyContracts.updateRule, {
      success: true,
      data: toContractRule(updated, conditions, actions),
      message: 'Rule updated successfully',
    });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return badRequestResponse(c, 'Invalid JSON');
    }
    return handleApiError(error, c);
  }
});

// ==================== Delete rule (soft delete) ====================
autoReplyRulesHandler.delete('/:id', async (c) => {
  try {
    const drizzleDb = createDbClient(c.env.DB);
    const ruleId = parseInt(c.req.param('id'));

    if (isNaN(ruleId)) {
      return badRequestResponse(c, 'Invalid rule ID');
    }

    const existing = await drizzleDb
      .select()
      .from(autoReplyRules)
      .where(and(eq(autoReplyRules.id, ruleId), isNull(autoReplyRules.deletedAt)))
      .get();

    if (!existing) {
      return notFoundResponse(c, 'Rule');
    }

    const previous = ruleState(existing, ...await loadRelations(drizzleDb, ruleId));
    const deletedAt = nowISO();

    // Soft delete
    await drizzleDb
      .update(autoReplyRules)
      .set({ deletedAt, isActive: false })
      .where(eq(autoReplyRules.id, ruleId));

    // Invalidate KV cache
    await invalidateRulesCache(existing.teamId, c.env);

    await new ActivityService(c.env.DB).logActivity({
      ...ruleActivity(c, existing, previous, { ...previous, isActive: false, deletedAt }),
      action: ACTIVITY_ACTIONS.AUTO_REPLY_RULE_DELETE,
    });

    return contractJson(c, autoReplyContracts.deleteRule, {
      success: true,
      message: 'Rule deleted successfully',
    });
  } catch (error) {
    return handleApiError(error, c);
  }
});

export default autoReplyRulesHandler;
