import type Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/websocket-broadcast-service', () => ({
  WebSocketBroadcastService: class { broadcastConversationEvent = vi.fn().mockResolvedValue(true); }
}));

import { createConversationUnreadCountQuery } from '@/modules/conversations/handlers/conversation-queries';
import { fastUnreadAggregate, legacyUnreadAggregate } from '@/modules/conversations/services/unread-stats-service';
import {
  endsUnreadSql,
  healMessageMarkers,
  lastAgentMessageExpression
} from '@/modules/conversations/services/message-markers-service';
import { autoCloseIdleConversations } from '@modules/conversations/services/auto-close-service';
import type { Bindings } from '@/types';
import {
  MIGRATION_SENT_UNREAD,
  addConv,
  addCustomer,
  addMsg,
  createDashboardDb,
  d1Of,
  readMigration
} from '@tests/helpers/sqlite-d1';

const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const DAY = 24 * 3600_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
/** What the broadcast write-back stores (see broadcast-sender.test.ts). */
const BROADCAST = '{"broadcastId":"b","broadcastKeepsUnread":true}';
/** A row written before migration 0080. */
const OLD_BROADCAST = '{"broadcastId":"b"}';
const user = { id: 'a1', role: 'admin' as const, allowedTeamIds: [] as number[] };

function setup(): Database.Database {
  const db = createDashboardDb({ markers: true });
  addCustomer(db, 1);
  addConv(db, 'c');
  addMsg(db, 'c', 'customer', ago(3000), { content: '請問營業時間' });
  return db;
}

const markerOf = (db: Database.Database) =>
  (db.prepare("SELECT last_agent_message_at AS a FROM conversations WHERE id = 'c'").get() as { a: string | null }).a;

/** Unread count as the stats (fast and fallback) and the list report it; all three must agree. */
async function unread(db: Database.Database): Promise<number> {
  const fast = Number((await fastUnreadAggregate(d1Of(db), user))?.unreadCount);
  const legacy = Number((await legacyUnreadAggregate(d1Of(db), user))?.unreadCount);
  const list = db.prepare(createConversationUnreadCountQuery(['c'])).get('c', 'a1') as { unreadCount: number };
  expect([legacy, list.unreadCount]).toEqual([fast, fast]);
  return fast;
}

describe('a broadcast keeps unread customer messages unread', () => {
  it('leaves the marker and every unread count alone, through soft delete, undelete and the heal', async () => {
    const db = setup();
    const id = addMsg(db, 'c', 'agent', ago(2000), { metadata: BROADCAST });
    expect(markerOf(db)).toBeNull();
    expect(await unread(db)).toBe(1);

    db.prepare('UPDATE messages SET deleted_at = ? WHERE id = ?').run(ago(0), id);
    db.prepare('UPDATE messages SET deleted_at = NULL WHERE id = ?').run(id);
    expect((await healMessageMarkers(d1Of(db), NOW)).corrected).toBe(0);
    expect(markerOf(db)).toBeNull();
    expect(await unread(db)).toBe(1);
  });

  it('a real reply after the broadcast still marks the conversation answered', async () => {
    const db = setup();
    addMsg(db, 'c', 'agent', ago(2000), { metadata: BROADCAST });
    addMsg(db, 'c', 'agent', ago(1000), { metadata: '{"attachmentIds":[]}' });
    expect(markerOf(db)).toBe(ago(1000));
    expect(await unread(db)).toBe(0);
  });

  it('does not bring back unread for broadcasts written before the change', async () => {
    const db = setup();
    addMsg(db, 'c', 'agent', ago(2000), { metadata: OLD_BROADCAST });
    expect((await healMessageMarkers(d1Of(db), NOW)).corrected).toBe(0);
    expect(await unread(db)).toBe(0);
  });

  it('migration 0081 can be re-run and carries the same rule as the code', () => {
    const db = setup();
    db.exec(readMigration(MIGRATION_SENT_UNREAD));
    const flat = (sql: string) => sql.replace(/\s+/g, ' ');
    const migration = flat(readMigration(MIGRATION_SENT_UNREAD));
    expect(migration).toContain(flat(endsUnreadSql('NEW')));
    expect(migration).toContain(flat(lastAgentMessageExpression('NEW.conversation_id').slice(1, -1)));
  });
});

describe('an agent reply clears unread only once the platform accepted it (0081)', () => {
  it('keeps unread for a held or failed reply and clears it on delivery', async () => {
    const db = setup();
    const id = addMsg(db, 'c', 'agent', ago(2000), { sent: 0 });
    expect(markerOf(db)).toBeNull();
    expect(await unread(db)).toBe(1);

    db.prepare("UPDATE messages SET delivery_status = 'failed' WHERE id = ?").run(id);
    expect((await healMessageMarkers(d1Of(db), NOW)).corrected).toBe(0);

    db.prepare('UPDATE messages SET is_sent = 1 WHERE id = ?').run(id);
    expect(markerOf(db)).toBe(ago(2000));
    expect(await unread(db)).toBe(0);
  });

  it('delivery never moves the marker back or lets a broadcast count', async () => {
    const db = setup();
    const late = addMsg(db, 'c', 'agent', ago(2000), { sent: 0 });
    const broadcast = addMsg(db, 'c', 'agent', ago(500), { sent: 0, metadata: BROADCAST });
    addMsg(db, 'c', 'agent', ago(1000));
    db.prepare('UPDATE messages SET is_sent = 1 WHERE id IN (?, ?)').run(late, broadcast);
    expect(markerOf(db)).toBe(ago(1000));
    expect((await healMessageMarkers(d1Of(db), NOW)).corrected).toBe(0);
  });

  it('brings unread back when the reply is recalled; a system message still counts', async () => {
    const db = setup();
    const id = addMsg(db, 'c', 'agent', ago(2000));
    db.prepare('UPDATE messages SET is_recalled = 1 WHERE id = ?').run(id);
    expect(markerOf(db)).toBeNull();
    expect(await unread(db)).toBe(1);

    addMsg(db, 'c', 'system', ago(1000));
    expect(markerOf(db)).toBe(ago(1000));
    expect(await unread(db)).toBe(0);
  });
});

describe('auto-close still counts a broadcast as activity', () => {
  it.each([
    ['a waiting conversation silent for 31 days', false],
    ['an answered conversation idle for 31 days', true]
  ])('keeps %s open after a recent broadcast', async (_label, answered) => {
    const db = createDashboardDb({ awaiting: true, hygiene: true });
    db.exec(`
      ALTER TABLE conversations ADD COLUMN updated_at TEXT;
      CREATE TABLE activities (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, user_name TEXT, user_role TEXT, action TEXT,
        resource_type TEXT, resource_id TEXT, details TEXT, ip_address TEXT, user_agent TEXT, created_at TEXT);
    `);
    addCustomer(db, 1);
    addConv(db, 'c');
    addMsg(db, 'c', 'customer', ago(32 * DAY));
    if (answered) { addMsg(db, 'c', 'agent', ago(31 * DAY)); }
    addMsg(db, 'c', 'agent', ago(DAY), { metadata: BROADCAST });

    const env = { DB: d1Of(db) } as unknown as Bindings;
    expect((await autoCloseIdleConversations(env, NOW)).closed).toBe(0);
    expect((await autoCloseIdleConversations(env, NOW + 40 * DAY)).closed).toBe(1);
  });
});
