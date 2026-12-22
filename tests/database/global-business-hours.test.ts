// A global off-hours rule on an unassigned conversation: open while any non-deleted team is open.

import Database from 'better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autoReplySchedules, teams } from '@/db/schema';
import { isWithinBusinessHours } from '@/modules/auto-reply/services/schedule-service';
import type { Bindings } from '@/types';
import { d1Of } from '../helpers/sqlite-d1';

// Monday 15:00 in Taipei
const NOW = new Date('2026-01-05T07:00:00Z');

describe('global business hours', () => {
  let sqlite: Database.Database;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    sqlite = new Database(':memory:');
    for (const table of [teams, autoReplySchedules]) {
      const { name, columns } = getTableConfig(table);
      sqlite.exec(`CREATE TABLE ${name} (${columns.map((c) => `"${c.name}"`).join(', ')})`);
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    sqlite.close();
  });

  const addTeam = (id: number, start: string, end: string, deletedAt: string | null = null) => {
    sqlite.prepare('INSERT INTO teams (id, name, deleted_at) VALUES (?, ?, ?)').run(id, `t${id}`, deletedAt);
    sqlite.prepare(`INSERT INTO auto_reply_schedules (id, team_id, day_of_week, start_time, end_time, timezone, is_active)
      VALUES (?, ?, 1, ?, ?, 'Asia/Taipei', 1)`).run(id, id, start, end);
  };
  const isOpen = () => isWithinBusinessHours(null, {
    DB: d1Of(sqlite), CACHE: { get: async () => null, put: async () => {} }
  } as unknown as Bindings);

  it('is open when a later team is open although the first one is closed', async () => {
    addTeam(1, '09:00', '12:00');
    addTeam(2, '09:00', '18:00');
    expect(await isOpen()).toBe(true);
  });

  it('ignores the schedule of a deleted team', async () => {
    addTeam(1, '09:00', '18:00', '2026-01-01T00:00:00Z');
    addTeam(2, '09:00', '12:00');
    expect(await isOpen()).toBe(false);
  });
});
