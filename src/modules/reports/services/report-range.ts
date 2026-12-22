// Report period boundaries. Report dates are Asia/Taipei calendar dates; stored timestamps are UTC ISO strings.

import { DAY_MS, TAIPEI_OFFSET_MS, isoOf, taipeiDateString } from '@/utils/taipei-time';
import type { ReportTimeRange } from '../types/report-types';

const ROLLING_DAYS: Partial<Record<ReportTimeRange, number>> = {
  last_24_hours: 1,
  last_7_days: 7,
  last_30_days: 30,
  last_90_days: 90
};

/** [months per period, periods back] for the calendar options. */
const CALENDAR: Partial<Record<ReportTimeRange, [number, number]>> = {
  current_month: [1, 0],
  last_month: [1, 1],
  current_quarter: [3, 0],
  last_quarter: [3, 1],
  current_year: [12, 0],
  last_year: [12, 1]
};

/** Taipei calendar date (YYYY-MM-DD) of a date-only or ISO timestamp input; null if it is not a real date. */
export function toTaipeiDay(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}:\d{2}(\.\d{3})?Z?)?$/.exec(value);
  if (!match) return null;
  const day = match[1]!;
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  // Date.parse rolls 2026-02-30 over into March, so require a round trip
  if (Number.isNaN(utcMidnight) || isoOf(utcMidnight).slice(0, 10) !== day) return null;
  if (!match[2]) return day;
  const instant = Date.parse(value);
  return Number.isNaN(instant) ? null : taipeiDateString(instant);
}

/** UTC instant of 00:00 Taipei on a YYYY-MM-DD day. */
const dayStartMs = (day: string): number => Date.parse(`${day}T00:00:00Z`) - TAIPEI_OFFSET_MS;

/** Inclusive UTC bounds of a report period. */
export function reportDateRange(
  nowMs: number,
  timeRange: ReportTimeRange = 'last_30_days',
  customStart?: string,
  customEnd?: string
): { startDate: string; endDate: string } {
  if (timeRange === 'custom') {
    const first = customStart ? toTaipeiDay(customStart) : null;
    const last = customEnd ? toTaipeiDay(customEnd) : null;
    if (!first || !last) throw new Error('Custom time range needs a valid start date and end date');
    if (first > last) throw new Error('Start date must not be after end date');
    return { startDate: isoOf(dayStartMs(first)), endDate: isoOf(dayStartMs(last) + DAY_MS - 1) };
  }

  const calendar = CALENDAR[timeRange];
  if (calendar) {
    const [months, back] = calendar;
    const today = new Date(nowMs + TAIPEI_OFFSET_MS);
    const year = today.getUTCFullYear();
    const firstMonth = Math.floor(today.getUTCMonth() / months) * months - back * months;
    // Date.UTC carries negative months into the previous year
    const monthStartMs = (month: number) => Date.UTC(year, month, 1) - TAIPEI_OFFSET_MS;
    return {
      startDate: isoOf(monthStartMs(firstMonth)),
      endDate: isoOf(back === 0 ? nowMs : monthStartMs(firstMonth + months) - 1)
    };
  }

  return { startDate: isoOf(nowMs - (ROLLING_DAYS[timeRange] ?? 30) * DAY_MS), endDate: isoOf(nowMs) };
}
