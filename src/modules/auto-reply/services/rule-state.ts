// The editable content of an auto-reply rule: what the activity log compares and a restore writes back.

import { eq } from 'drizzle-orm';
import type { Database } from '@/db/drizzle-factory';
import { autoReplyActions, autoReplyConditions, autoReplyRules, autoReplySchedules } from '@/db/schema';

type RuleRow = typeof autoReplyRules.$inferSelect;
type ConditionRow = typeof autoReplyConditions.$inferSelect;
type ActionRow = typeof autoReplyActions.$inferSelect;
type ScheduleRow = typeof autoReplySchedules.$inferSelect;

export function loadRelations(db: Database, ruleId: number) {
  return Promise.all([
    db.select().from(autoReplyConditions).where(eq(autoReplyConditions.ruleId, ruleId)).orderBy(autoReplyConditions.id),
    db.select().from(autoReplyActions).where(eq(autoReplyActions.ruleId, ruleId)).orderBy(autoReplyActions.sortOrder),
  ]);
}

/** Child row ids are left out: they change on every save. */
export function ruleState(rule: RuleRow, conditions: ConditionRow[], actions: ActionRow[]) {
  return {
    name: rule.name,
    triggerType: rule.triggerType,
    priority: rule.priority,
    isActive: rule.isActive ?? true,
    allowPushFallback: rule.allowPushFallback ?? false,
    deletedAt: rule.deletedAt ?? null,
    conditions: conditions.map(row => ({
      conditionType: row.conditionType, value: row.value,
      caseSensitive: row.caseSensitive ?? false, matchMode: row.matchMode || 'any',
    })),
    actions: actions.map(row => ({ actionType: row.actionType, content: row.content, sortOrder: row.sortOrder ?? 0 })),
  };
}

export function scheduleState(rows: ScheduleRow[]) {
  return {
    days: rows
      .map(row => ({
        dayOfWeek: row.dayOfWeek, startTime: row.startTime, endTime: row.endTime,
        timezone: row.timezone ?? 'Asia/Taipei', isActive: row.isActive ?? true,
      }))
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek),
  };
}
