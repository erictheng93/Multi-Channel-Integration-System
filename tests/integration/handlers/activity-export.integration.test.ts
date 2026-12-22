/** GET /api/activities/export: same access scope and filters as the list, capped, against real SQLite. */
import { describe, test, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { Hono, type MiddlewareHandler } from 'hono';

const handle = vi.hoisted(() => ({ db: null as unknown, payload: { userId: 'u1', role: 'agent' } }));
vi.mock('@/db/drizzle-factory', () => ({ createDbClient: () => handle.db }));
vi.mock('@/middleware/auth', () => ({
  jwtAuth: (async (c, next) => { c.set('jwtPayload' as never, handle.payload as never); await next(); }) satisfies MiddlewareHandler
}));

import { activityHandler } from '@modules/activities/handlers/activity';

describe('activity export', () => {
  let sqlite: Database.Database;
  const app = new Hono().route('/api/activities', activityHandler);
  const get = (query = '') => app.request(`/api/activities/export${query}`, {}, { DB: {} });
  const add = (userId: string, action: string, createdAt = '2026-12-05T20:00:00.000Z') =>
    sqlite
      .prepare('INSERT INTO activities (user_id, user_name, user_role, action, resource_type, created_at) VALUES (?,?,?,?,?,?)')
      .run(userId, `=name-${userId}`, 'agent', action, 'tag', createdAt);

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.exec(`CREATE TABLE activities (
      id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, user_name TEXT NOT NULL, user_role TEXT NOT NULL,
      action TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT, details TEXT,
      ip_address TEXT, user_agent TEXT, created_at TEXT)`);
    handle.db = drizzle(sqlite);
    handle.payload = { userId: 'u1', role: 'agent' };
  });

  test('an agent exports only their own rows, escaped, in Taipei time', async () => {
    add('u1', 'tag_create');
    add('u2', 'tag_delete');

    const res = await get('?userId=u2');
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/csv');
    expect(res.headers.get('X-Export-Truncated')).toBeNull();
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text).toContain('"2026-12-06 04:00:00","\'=name-u1","agent","tag_create"');
    expect(text).not.toContain('tag_delete');
  });

  test('admin filters apply', async () => {
    handle.payload = { userId: 'admin', role: 'admin' };
    add('u1', 'tag_create');
    add('u2', 'tag_delete');

    const text = await (await get('?action=tag_delete')).text();

    expect(text).toContain('tag_delete');
    expect(text).not.toContain('tag_create');
  });

  test('caps the rows and says so', async () => {
    sqlite.transaction(() => { for (let i = 0; i < 5001; i++) add('u1', 'tag_create'); })();

    const res = await get();

    expect(res.headers.get('X-Export-Truncated')).toBe('5000');
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe('X-Export-Truncated');
    expect((await res.text()).split('\n')).toHaveLength(5001);
  });
});
