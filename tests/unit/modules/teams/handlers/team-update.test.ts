// PUT /api/teams/:id may only write name, description and isActive: deleting a team is admin-only.

import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import type { Context, Next } from 'hono';
import { d1Of } from '../../../../helpers/sqlite-d1';

vi.mock('@/middleware/auth', () => {
  const pass = () => (_c: Context, next: Next) => next();
  return {
    jwtAuth: (c: Context, next: Next) => { c.set('user' as never, { id: 'sup1', role: 'agent' } as never); return next(); },
    requireTeamRole: pass,
    requireManagerOrAdmin: pass,
    requireAdmin: pass
  };
});
vi.mock('@modules/activities', () => ({
  ActivityCapture: class { buildReversibleLog() { return null; } async logOnly() {} },
  ACTIVITY_ACTIONS: {},
  RESOURCE_TYPES: {}
}));

const { default: teamCrud } = await import('@/modules/teams/handlers/team-crud');

function seed(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE teams (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT, qr_code TEXT, is_active INTEGER,
      created_at TEXT, updated_at TEXT, deleted_at TEXT);
    CREATE TABLE agents (id TEXT PRIMARY KEY, is_active INTEGER, deleted_at TEXT);
    CREATE TABLE agent_teams (agent_id TEXT, team_id INTEGER);
    CREATE TABLE conversations (id TEXT PRIMARY KEY, assigned_team_id INTEGER);
    INSERT INTO teams (id, name, qr_code, is_active, created_at) VALUES (3, 'Support', 'qr-3', 1, '2026-01-01');
  `);
  return db;
}

const put = (db: Database.Database, body: unknown) => teamCrud.request('/3', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
}, { DB: d1Of(db) });

const row = (db: Database.Database) => db.prepare('SELECT * FROM teams').get() as Record<string, unknown>;

describe('PUT /api/teams/:id', () => {
  it('ignores columns outside the allowlist', async () => {
    const db = seed();
    await put(db, { name: 'Renamed', deletedAt: '2026-01-01T00:00:00Z', qrCode: 'stolen', createdAt: 'x', id: 999 });
    expect(row(db)).toMatchObject({ id: 3, name: 'Renamed', deleted_at: null, qr_code: 'qr-3', created_at: '2026-01-01' });
  });

  it.each([[{ name: '  ' }], [{ isActive: 'no' }], [{ deletedAt: 'now' }]])('rejects %j', async (body) => {
    const db = seed();
    expect((await put(db, body)).status).toBe(400);
    expect(row(db)).toMatchObject({ name: 'Support', deleted_at: null, is_active: 1 });
  });
});
