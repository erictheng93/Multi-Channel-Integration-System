// ActivityStatsService against a real SQLite-backed D1 double: the period filters, the system
// actor exclusion and the json_extract "restorable" predicate are the SQL that runs in production.

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { d1Of } from '../../../../helpers/sqlite-d1';
import { ActivityStatsService } from '@modules/activities/services/ActivityStatsService';

const NOW = new Date('2026-03-27T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function hoursAgo(hours: number): string {
  return new Date(NOW.getTime() - hours * HOUR).toISOString();
}

interface Row {
  userId: string;
  userRole?: string;
  action?: string;
  resourceType?: string;
  createdAt: string;
  details?: string | null;
}

describe('ActivityStatsService (real SQL)', () => {
  let sqlite: Database.Database;
  let service: ActivityStatsService;

  function seed(rows: Row[]) {
    const insert = sqlite.prepare(
      `INSERT INTO activities (user_id, user_name, user_role, action, resource_type, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of rows) {
      insert.run(r.userId, `name-${r.userId}`, r.userRole ?? 'agent', r.action ?? 'team_create',
        r.resourceType ?? 'team', r.details ?? null, r.createdAt);
    }
  }

  function reversible(overrides: { restoredByActivityId?: number | null; expiresAt?: string } = {}): string {
    return JSON.stringify({
      reversible: true,
      restoredByActivityId: overrides.restoredByActivityId ?? null,
      restorePolicy: { expiresAt: overrides.expiresAt ?? new Date(NOW.getTime() + HOUR).toISOString(), requiresAdmin: false }
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    sqlite = new Database(':memory:');
    sqlite.exec(`CREATE TABLE activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL, user_name TEXT NOT NULL, user_role TEXT NOT NULL,
      action TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT,
      details TEXT, ip_address TEXT, user_agent TEXT, created_at TEXT
    )`);
    service = new ActivityStatsService(d1Of(sqlite));
  });

  afterEach(() => {
    vi.useRealTimers();
    sqlite.close();
  });

  describe('getOverview', () => {
    it('counts only the window, and keeps the system actor out of users but not out of totals', async () => {
      seed([
        { userId: 'a', action: 'team_create', createdAt: hoursAgo(1) },
        { userId: 'a', action: 'team_update', createdAt: hoursAgo(2) },
        { userId: 'b', action: 'team_create', createdAt: hoursAgo(3) },
        { userId: 'system', action: 'conversation_close', createdAt: hoursAgo(4) },
        { userId: 'system', action: 'conversation_close', createdAt: hoursAgo(5) },
        { userId: 'system', action: 'conversation_close', createdAt: hoursAgo(6) },
        { userId: 'a', action: 'team_create', createdAt: hoursAgo(24 * 8) }
      ]);

      const overview = await service.getOverview(7);

      expect(overview.totalActivities).toBe(6);
      expect(overview.activeUserCount).toBe(2);
      expect(overview.topUsers.map(u => u.userName)).toEqual(['name-a', 'name-b']);
      expect(overview.actionStats).toEqual({ team_create: 2, team_update: 1, conversation_close: 3 });
      expect(overview.dailyStats).toEqual([{ date: '2026-03-27', count: 6 }]);
    });

    it('restorableCount = reversible, not yet restored, window still open; malformed details are skipped', async () => {
      seed([
        { userId: 'a', createdAt: hoursAgo(1), details: reversible() },
        { userId: 'a', createdAt: hoursAgo(1), details: reversible({ restoredByActivityId: 9 }) },
        { userId: 'a', createdAt: hoursAgo(1), details: reversible({ expiresAt: hoursAgo(0.5) }) },
        { userId: 'a', createdAt: hoursAgo(1), details: JSON.stringify({ reversible: false, irreversibleReason: 'x' }) },
        { userId: 'a', createdAt: hoursAgo(1), details: 'not json {' },
        { userId: 'a', createdAt: hoursAgo(1), details: null }
      ]);

      const overview = await service.getOverview(7);

      expect(overview.totalActivities).toBe(6);
      expect(overview.restorableCount).toBe(1);
    });
  });
});
