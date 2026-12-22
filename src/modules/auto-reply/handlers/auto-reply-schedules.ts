// src/modules/auto-reply/handlers/auto-reply-schedules.ts
// CRUD handler for auto-reply business hours schedules

import { Hono } from 'hono';
import type { Bindings } from '@/types';
import { jwtAuth, requireAdmin } from '@/middleware/auth';
import { createDbClient } from '@/db/drizzle-factory';
import { autoReplySchedules } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { invalidateScheduleCache } from '../services/schedule-service';
import { scheduleState } from '../services/rule-state';
import {
  badRequestResponse,
  handleApiError,
} from '@/utils/api-response';
import { nowISO } from '@/utils/timestamp';
import { ActivityService, ACTIVITY_ACTIONS, RESOURCE_TYPES } from '@modules/activities';
import { activityMeta } from '@modules/activities/utils/activity-meta';
import { diffChanges } from '@modules/activities/utils/diff-changes';
import { reversibleDetails } from '@modules/activities/utils/reversible';
import type { BulkUpsertScheduleRequest } from '../types';
import { autoReplyContracts, type AutoReplySchedule } from '@shared/api-contracts';
import { contractJson } from '@/utils/api-contract-response';

const autoReplySchedulesHandler = new Hono<{ Bindings: Bindings }>();

type AutoReplyScheduleRow = typeof autoReplySchedules.$inferSelect;

function toContractSchedule(schedule: AutoReplyScheduleRow): AutoReplySchedule {
  return {
    id: schedule.id,
    teamId: schedule.teamId,
    dayOfWeek: schedule.dayOfWeek,
    startTime: schedule.startTime,
    endTime: schedule.endTime,
    timezone: schedule.timezone ?? 'Asia/Taipei',
    isActive: schedule.isActive ?? true,
  };
}

/** One entry per weekday, so the activity log shows which days changed. */
function loggableSchedule(rows: AutoReplyScheduleRow[]): Record<string, string> {
  return Object.fromEntries(rows.map(row => [
    `day${row.dayOfWeek}`,
    `${row.startTime}-${row.endTime} ${row.timezone}${row.isActive ? '' : '（停用）'}`,
  ]));
}

autoReplySchedulesHandler.use('/*', jwtAuth);
// Writes are admin-only (matches frontend requiresAdmin); role comes from D1.
autoReplySchedulesHandler.on(['POST', 'PUT', 'DELETE'], '/*', requireAdmin());

// ==================== Get team schedules ====================
autoReplySchedulesHandler.get('/', async (c) => {
  try {
    const drizzleDb = createDbClient(c.env.DB);
    const payload = c.get('jwtPayload');
    const teamId = parseInt(c.req.query('teamId') || '') || c.get('contextTeamId') || payload?.primaryTeamId;

    if (!teamId) {
      return badRequestResponse(c, 'teamId is required');
    }
    const reader = c.get('user');
    if (reader.role !== 'admin' && !reader.allowedTeamIds?.includes(teamId)) {
      return c.json({ success: false, error: 'Forbidden' }, 403);
    }

    const schedules = await drizzleDb
      .select()
      .from(autoReplySchedules)
      .where(eq(autoReplySchedules.teamId, teamId))
      .orderBy(autoReplySchedules.dayOfWeek);

    return contractJson(c, autoReplyContracts.getSchedules, {
      success: true,
      data: schedules.map(toContractSchedule),
      message: 'Schedules retrieved successfully',
    });
  } catch (error) {
    return handleApiError(error, c);
  }
});

// ==================== Bulk upsert schedules ====================
autoReplySchedulesHandler.post('/', async (c) => {
  try {
    const drizzleDb = createDbClient(c.env.DB);
    const payload = c.get('jwtPayload');
    const body = await c.req.json<BulkUpsertScheduleRequest>();

    const teamId = parseInt(c.req.query('teamId') || '') || c.get('contextTeamId') || payload?.primaryTeamId;
    if (!teamId) {
      return badRequestResponse(c, 'teamId is required');
    }

    if (!body.schedules || !Array.isArray(body.schedules) || body.schedules.length === 0) {
      return badRequestResponse(c, 'schedules array is required');
    }

    // Validate schedule entries
    for (const sched of body.schedules) {
      if (sched.dayOfWeek < 0 || sched.dayOfWeek > 6) {
        return badRequestResponse(c, `Invalid dayOfWeek: ${sched.dayOfWeek}. Must be 0-6`);
      }
      if (!isValidTime(sched.startTime)) {
        return badRequestResponse(c, `Invalid startTime format: ${sched.startTime}. Use HH:mm`);
      }
      if (!isValidTime(sched.endTime)) {
        return badRequestResponse(c, `Invalid endTime format: ${sched.endTime}. Use HH:mm`);
      }
    }

    const now = nowISO();
    const timezone = body.timezone || 'Asia/Taipei';

    const values = body.schedules.map((sched) => ({
      teamId,
      dayOfWeek: sched.dayOfWeek,
      startTime: sched.startTime,
      endTime: sched.endTime,
      timezone,
      isActive: sched.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    }));

    const [previous, , inserted] = await drizzleDb.batch([
      drizzleDb.select().from(autoReplySchedules).where(eq(autoReplySchedules.teamId, teamId)),
      drizzleDb.delete(autoReplySchedules).where(eq(autoReplySchedules.teamId, teamId)),
      drizzleDb.insert(autoReplySchedules).values(values).returning(),
    ])

    // Invalidate KV cache
    await invalidateScheduleCache(teamId, c.env);

    const changes = diffChanges(loggableSchedule(previous), loggableSchedule(inserted));
    if (changes.length > 0) {
      await new ActivityService(c.env.DB).logActivity({
        ...activityMeta(c),
        action: ACTIVITY_ACTIONS.AUTO_REPLY_SCHEDULE_UPDATE,
        resourceType: RESOURCE_TYPES.AUTO_REPLY,
        resourceId: String(teamId),
        details: {
          teamId,
          changes,
          ...reversibleDetails({
            restoreHandler: 'auto_reply.schedule',
            previousState: { teamId, ...scheduleState(previous) },
            newState: scheduleState(inserted),
          }),
        },
      });
    }

    return contractJson(c, autoReplyContracts.saveSchedules, {
      success: true,
      data: inserted.map(toContractSchedule),
      message: 'Schedules updated successfully',
    });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return badRequestResponse(c, 'Invalid JSON');
    }
    return handleApiError(error, c);
  }
});

// ==================== Helpers ====================

function isValidTime(time: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

export default autoReplySchedulesHandler;
