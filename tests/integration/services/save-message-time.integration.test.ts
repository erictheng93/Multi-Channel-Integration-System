// saveMessage: created_at of a late message, and errors without message content. Real SQLite + Drizzle.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Sqlite from 'better-sqlite3';
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { conversationReadStates, conversations, messages } from '@/db/schema';
import type { Bindings } from '@/types';
import { saveMessage } from '@modules/integrations/services/webhook-conversation-service';
import { d1Of } from '../../helpers/sqlite-d1';

function createTable(sqlite: Sqlite.Database, table: SQLiteTable): void {
  const config = getTableConfig(table);
  sqlite.exec(`CREATE TABLE "${config.name}" (${config.columns.map(column =>
    `"${column.name}" ${column.getSQLType()}${column.primary ? ' PRIMARY KEY' : ''}`).join(', ')})`);
}

describe('saveMessage time of a late message', () => {
  const NOW = '2026-12-24T06:00:00.000Z'; // 14:00 Taipei
  const EVENT = '2026-12-24T05:00:00.000Z';
  let sqlite: Sqlite.Database;
  let env: Bindings;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) });
    sqlite = new Sqlite(':memory:');
    for (const table of [conversations, messages, conversationReadStates]) createTable(sqlite, table);
    sqlite.prepare("INSERT INTO conversations (id, customer_id) VALUES ('conv-1', 1)").run();
    env = { DB: d1Of(sqlite) } as unknown as Bindings;
  });
  afterEach(() => vi.useRealTimers());

  const saveAt = async (eventTime: string | number | undefined) => {
    const id = await saveMessage(env, 'conv-1', 1, 'Hello', 'text', null, 'Ann', null, 'line', undefined,
      typeof eventTime === 'string' ? Date.parse(eventTime) : eventTime);
    return (sqlite.prepare('SELECT created_at AS at FROM messages WHERE id = ?').get(id) as { at: string }).at;
  };

  it('stores the platform event time', async () => {
    expect(await saveAt(EVENT)).toBe(EVENT);
  });

  it.each([
    ['missing', undefined],
    ['not a number', Number.NaN],
    ['in the future', '2026-12-24T07:00:00.000Z'],
    ['from the previous Taipei day', '2026-12-23T15:59:00.000Z'],
  ])('uses now when the event time is %s', async (_name, eventTime) => {
    expect(await saveAt(eventTime)).toBe(NOW);
  });

  it.each([
    ['an agent replied', "INSERT INTO messages (id, conversation_id, sender_type, is_sent, created_at) VALUES ('r', 'conv-1', 'agent', 1, '2026-12-24T05:30:00.000Z')"],
    ['an agent reply is still being delivered', "INSERT INTO messages (id, conversation_id, sender_type, is_sent, created_at) VALUES ('r', 'conv-1', 'agent', 0, '2026-12-24T05:30:00.000Z')"],
    ['the conversation was closed', "UPDATE conversations SET unread_floor_at = '2026-12-24T05:30:00.000Z'"],
    ['an agent read it', "INSERT INTO conversation_read_states (agent_id, conversation_id, last_read_at) VALUES ('a', 'conv-1', '2026-12-24T05:30:00.000Z')"],
  ])('uses now when %s since the event, so the message stays unread', async (_name, statement) => {
    sqlite.exec(statement);
    expect(await saveAt(EVENT)).toBe(NOW);
  });

  it('never moves lastMessageAt backwards', async () => {
    await saveAt(undefined);
    await saveAt(EVENT);
    expect(sqlite.prepare('SELECT last_message_at AS at FROM conversations').get()).toEqual({ at: NOW });
  });

  it('a failed insert reports the database error without the message content', async () => {
    sqlite.exec('DROP TABLE messages');
    const error = await saveMessage(env, 'conv-1', 1, 'my secret', 'text', null, null, null, 'line').catch((e: Error) => e);
    expect((error as Error).message).toContain('no such table');
    expect((error as Error).message).not.toContain('my secret');
    expect((error as Error).cause).toBeInstanceOf(Error);
  });
});
