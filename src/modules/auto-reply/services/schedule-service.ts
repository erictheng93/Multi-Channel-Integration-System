// src/modules/auto-reply/services/schedule-service.ts
// Determines if the current time is within business hours for a team

import type { Bindings } from '@/types';
import type { ScheduleData } from '../types';
import { createDbClient } from '@/db/drizzle-factory';
import { autoReplySchedules, teams } from '@/db/schema';
import { and, eq, getTableColumns, isNull } from 'drizzle-orm';
import { createContextLogger } from '@/utils/logger';

const log = createContextLogger('ScheduleService');

const KV_SCHEDULE_PREFIX = 'auto-reply:schedule:';
const KV_SCHEDULE_TTL = 300; // 5 minutes

/**
 * Check if the current time is within business hours for a team.
 * Returns true if currently within business hours.
 * If no schedule is defined, returns true (always business hours = no off-hours reply).
 * A null team (global rule, unassigned conversation) is open while any non-deleted team
 * with a schedule is open; teams without a schedule do not count.
 */
export async function isWithinBusinessHours(
  teamId: number | null,
  env: Bindings
): Promise<boolean> {
  try {
    const schedules = await getSchedules(teamId, env)
    if (teamId !== null || schedules.length === 0) {
      return evaluateBusinessHours(schedules).isOpen
    }
    // Each team is evaluated on its own: there is one row per weekday per team.
    return [...new Set(schedules.map((s) => s.teamId))]
      .some((id) => evaluateBusinessHours(schedules.filter((s) => s.teamId === id)).isOpen)
  } catch (error) {
    log.error('Error checking business hours', {
      teamId,
      error: error instanceof Error ? error.message : String(error),
    });
    // On error, assume business hours (don't trigger off-hours reply)
    return true;
  }
}

export interface BusinessHoursStatus {
  /** false when no schedule is configured at all (treated as always open, like isWithinBusinessHours). */
  hasSchedule: boolean;
  isOpen: boolean;
  timezone: string;
  /** 'HH:mm' in `timezone` when open and a closing time applies today; otherwise null. */
  closesAt: string | null;
  /** Next opening, in `timezone`, when closed: { dayOfWeek, time }; otherwise null. */
  opensAt: { dayOfWeek: number; time: string } | null;
}

/**
 * Business-hours state evaluated server-side in the schedule's own timezone (default Asia/Taipei),
 * with the closing / next opening time for display.
 */
export function evaluateBusinessHours(schedules: ScheduleData[], now: Date = new Date()): BusinessHoursStatus {
  const active = schedules.filter((s) => s.isActive);
  const timezone = schedules[0]?.timezone || 'Asia/Taipei';
  if (active.length === 0) {
    return { hasSchedule: schedules.length > 0, isOpen: schedules.length === 0, timezone, closesAt: null, opensAt: null };
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    weekday: 'short',
  }).formatToParts(now);
  // hour12:false can render midnight as "24" in some engines
  const hour = parseInt(parts.find((p) => p.type === 'hour')?.value || '0') % 24;
  const minute = parseInt(parts.find((p) => p.type === 'minute')?.value || '0');
  const day = weekdayToNumber(parts.find((p) => p.type === 'weekday')?.value || 'Sun');
  const current = hour * 60 + minute;

  const today = active.find((s) => s.dayOfWeek === day);
  if (today) {
    const start = parseTimeToMinutes(today.startTime);
    const end = parseTimeToMinutes(today.endTime);
    const open = end <= start ? current >= start || current <= end : current >= start && current <= end;
    if (open) {
      return { hasSchedule: true, isOpen: true, timezone, closesAt: today.endTime, opensAt: null };
    }
    if (current < start) {
      return { hasSchedule: true, isOpen: false, timezone, closesAt: null, opensAt: { dayOfWeek: day, time: today.startTime } };
    }
  }

  for (let offset = 1; offset <= 7; offset++) {
    const candidate = active.find((s) => s.dayOfWeek === (day + offset) % 7);
    if (candidate) {
      return {
        hasSchedule: true,
        isOpen: false,
        timezone,
        closesAt: null,
        opensAt: { dayOfWeek: candidate.dayOfWeek, time: candidate.startTime },
      };
    }
  }
  return { hasSchedule: true, isOpen: false, timezone, closesAt: null, opensAt: null };
}

/** Load the team's schedules (KV cached) and evaluate them now. */
export async function getBusinessHoursStatus(teamId: number, env: Bindings): Promise<BusinessHoursStatus> {
  return evaluateBusinessHours(await getSchedules(teamId, env));
}

/** A null team ID loads the active schedules of all non-deleted teams. */
async function getSchedules(teamId: number | null, env: Bindings): Promise<ScheduleData[]> {
  const kvKey = `${KV_SCHEDULE_PREFIX}${teamId ?? 'global'}`

  // Try KV cache first
  try {
    const cached = await env.CACHE.get(kvKey, 'json');
    if (cached) {
      return cached as ScheduleData[];
    }
  } catch {
    // KV miss or error — fall through to D1
  }

  // Query D1
  const drizzleDb = createDbClient(env.DB);
  const rows = teamId === null
    ? await drizzleDb
      .select(getTableColumns(autoReplySchedules))
      .from(autoReplySchedules)
      .innerJoin(teams, and(eq(teams.id, autoReplySchedules.teamId), isNull(teams.deletedAt)))
      .where(eq(autoReplySchedules.isActive, true))
    : await drizzleDb
      .select()
      .from(autoReplySchedules)
      .where(eq(autoReplySchedules.teamId, teamId));

  const schedules: ScheduleData[] = rows.map((row) => ({
    id: row.id,
    teamId: row.teamId,
    dayOfWeek: row.dayOfWeek,
    startTime: row.startTime,
    endTime: row.endTime,
    timezone: row.timezone || 'Asia/Taipei',
    isActive: row.isActive ?? true,
  }));

  // Cache in KV
  try {
    await env.CACHE.put(kvKey, JSON.stringify(schedules), {
      expirationTtl: KV_SCHEDULE_TTL,
    });
  } catch {
    // Non-fatal: cache write failure
  }

  return schedules;
}

/**
 * Invalidate KV cache for a team's schedules.
 */
export async function invalidateScheduleCache(
  teamId: number,
  env: Bindings
): Promise<void> {
  try {
    await Promise.all([
      env.CACHE.delete(`${KV_SCHEDULE_PREFIX}${teamId}`),
      env.CACHE.delete(`${KV_SCHEDULE_PREFIX}global`),
    ])
  } catch {
    // Non-fatal
  }
}

// ==================== Helpers ====================

function parseTimeToMinutes(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

function weekdayToNumber(weekday: string): number {
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return map[weekday] ?? 0;
}
