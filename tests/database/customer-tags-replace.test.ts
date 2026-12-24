// PUT /api/customers/:customerId/tags must replace the tag set atomically.

import Database from 'better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { Hono, type Context, type Next } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { customers, tags } from '@/db/schema';
import { customerTagsHandler } from '@/modules/customer/handlers/customer-tags';
import { d1Of } from '../helpers/sqlite-d1';

vi.mock('@modules/activities', () => ({
  ActivityService: class { async logActivity() {} }, ACTIVITY_ACTIONS: {}, RESOURCE_TYPES: {}
}));
vi.mock('@/services/websocket-broadcast-service', () => ({
  WebSocketBroadcastService: class { async broadcastCustomerTagEvent() {} }
}));

function seed(tagCount: number): Database.Database {
  const db = new Database(':memory:');
  for (const table of [customers, tags]) {
    const { name, columns } = getTableConfig(table);
    db.exec(`CREATE TABLE ${name} (${columns.map((c) => `"${c.name}"`).join(', ')})`);
  }
  db.exec(`
    CREATE TABLE customer_tags (customer_id INTEGER, tag_id INTEGER, assigned_by TEXT NOT NULL,
      assigned_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (customer_id, tag_id));
    INSERT INTO customers (id) VALUES (1);
    INSERT INTO customer_tags (customer_id, tag_id, assigned_by) VALUES (1, 999, 'a1');
  `);
  for (let id = 1; id <= tagCount; id++) { db.prepare('INSERT INTO tags (id, name, is_active) VALUES (?, ?, 1)').run(id, `t${id}`); }
  return db;
}

function put(db: Database.Database, tagIds: number[]) {
  const app = new Hono<{ Bindings: { DB: D1Database } }>();
  app.use('*', async (c: Context, next: Next) => {
    c.set('jwtPayload', { userId: 'a1', role: 'admin' });
    c.set('validatedParams' as never, { customerId: 1 } as never);
    return next();
  });
  app.put('/customers/:customerId/tags', (c) => customerTagsHandler.setCustomerTags(c as never));
  return app.request('/customers/1/tags', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tagIds })
  }, { DB: d1Of(db) });
}

const assigned = (db: Database.Database) =>
  (db.prepare('SELECT tag_id AS id FROM customer_tags ORDER BY tag_id').all() as Array<{ id: number }>).map((r) => r.id);

describe('replacing customer tags', () => {
  it('stores more rows than one D1 statement can bind', async () => {
    const db = seed(70);
    const ids = Array.from({ length: 70 }, (_, i) => i + 1);
    expect((await put(db, ids)).status).toBe(200);
    expect(assigned(db)).toEqual(ids);
  });

  it('keeps deactivated tags, which the client never sees', async () => {
    const db = seed(2);
    db.exec(`INSERT INTO tags (id, name, is_active) VALUES (3, 'off', 0);
      INSERT INTO customer_tags (customer_id, tag_id, assigned_by) VALUES (1, 1, 'a1'), (1, 3, 'a1')`);
    expect((await put(db, [2])).status).toBe(200);
    expect(assigned(db)).toEqual([2, 3]);
  });

  it('keeps the old tags when the insert fails', async () => {
    const db = seed(2);
    db.exec("CREATE TRIGGER block_insert BEFORE INSERT ON customer_tags BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    expect((await put(db, [1, 2])).status).toBe(500);
    expect(assigned(db)).toEqual([999]);
  });
});
