import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createDbClient } from '@/db/drizzle-factory';
import { insertMessageWithAttachments } from '@/services/message-attachments';

const databases: Database.Database[] = [];
afterEach(() => databases.splice(0).forEach(db => db.close()));

function setup(beforeBatch?: (db: Database.Database) => void) {
  const sqlite = new Database(':memory:');
  databases.push(sqlite);
  sqlite.exec(`
    CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT, sender_type TEXT,
      agent_sender_id TEXT, content TEXT, is_sent INTEGER, customer_sender_id INTEGER,
      message_type TEXT, platform_message_id TEXT, is_recalled INTEGER, recall_deadline TEXT,
      recalled_at TEXT, sent_at TEXT, delivery_status TEXT, reply_to_message_id TEXT,
      thread_id TEXT, session_id TEXT, session_sequence INTEGER, metadata TEXT, sender_name TEXT,
      read_by TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
    CREATE TABLE file_attachments (id TEXT PRIMARY KEY, message_id TEXT, conversation_id TEXT,
      filename TEXT, mime_type TEXT, file_size INTEGER, file_url TEXT, r2_key TEXT,
      upload_status TEXT, uploaded_by TEXT, created_at TEXT, updated_at TEXT);
    INSERT INTO file_attachments (id, uploaded_by, conversation_id, message_id)
      VALUES ('free', 'agent-1', NULL, NULL), ('scoped', 'agent-1', 'conv-1', NULL),
        ('foreign', 'agent-2', NULL, NULL), ('linked', 'agent-1', 'conv-1', 'old-message'),
        ('other-conversation', 'agent-1', 'conv-2', NULL);
    INSERT INTO file_attachments (id, uploaded_by, conversation_id, message_id, mime_type)
      VALUES ('img-1', 'agent-1', NULL, NULL, 'image/jpeg'), ('img-2', 'agent-1', NULL, NULL, 'image/png'),
        ('pdf-1', 'agent-1', NULL, NULL, 'application/pdf');
  `);
  function prepare(query: string) {
    const statement = {
      params: [] as unknown[],
      bind(...params: unknown[]) { this.params = params; return this; },
      async raw() { return sqlite.prepare(query).raw().all(...this.params); },
      async all() { return { results: sqlite.prepare(query).all(...this.params) }; },
      // Mirror real D1: meta.changes includes rows changed by triggers (better-sqlite3's
      // own .changes does not), and RETURNING rows come back in results.
      async run() {
        const totalChanges = () => (sqlite.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
        const before = totalChanges();
        const prepared = sqlite.prepare(query);
        const results = prepared.reader ? prepared.all(...this.params) : (prepared.run(...this.params), []);
        return { results, meta: { changes: totalChanges() - before } };
      },
    };
    return statement;
  }
  const d1 = {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      beforeBatch?.(sqlite);
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as D1Database;
  return { sqlite, d1, db: createDbClient(d1) };
}

const message = {
  id: 'new-message', conversationId: 'conv-1', senderType: 'agent',
  agentSenderId: 'agent-1', content: 'hello', isSent: false,
};

describe('message attachment ownership and atomic claims', () => {
  it('rejects more than ten uploads without creating a message', async () => {
    const { sqlite, d1, db } = setup();
    const ids = ['free', 'scoped'];
    for (let index = 0; index < 9; index++) {
      const id = `extra-${index}`;
      ids.push(id);
      sqlite.prepare('INSERT INTO file_attachments (id, uploaded_by) VALUES (?, ?)').run(id, 'agent-1');
    }
    await expect(insertMessageWithAttachments(d1, db, message, ids, 'agent-1')).rejects.toThrow('Invalid attachments');
    expect(sqlite.prepare('SELECT id FROM messages').all()).toEqual([]);
  });

  it.each([['foreign'], ['linked'], ['other-conversation'], ['missing'], ['free', 'foreign'],
    ['free', 'free'], [42], 'free'].map(ids => ({ ids })))('rejects invalid attachment set $ids without any writes', async ({ ids }) => {
    const { sqlite, d1, db } = setup();
    await expect(insertMessageWithAttachments(d1, db, message, ids, 'agent-1')).rejects.toThrow();
    expect(sqlite.prepare('SELECT id FROM messages').all()).toEqual([]);
    expect(sqlite.prepare("SELECT message_id FROM file_attachments WHERE id = 'free'").get())
      .toEqual({ message_id: null });
  });

  it('claims own unlinked uploads in null or target conversation with the new message', async () => {
    const { sqlite, d1, db } = setup();
    await insertMessageWithAttachments(d1, db, message, ['free', 'scoped'], 'agent-1');
    expect(sqlite.prepare('SELECT id, is_sent FROM messages').all())
      .toEqual([{ id: 'new-message', is_sent: 0 }]);
    expect(sqlite.prepare("SELECT id, message_id, conversation_id FROM file_attachments WHERE id IN ('free','scoped') ORDER BY id").all())
      .toEqual([
        { id: 'free', message_id: 'new-message', conversation_id: 'conv-1' },
        { id: 'scoped', message_id: 'new-message', conversation_id: 'conv-1' },
      ]);
  });

  it('creates neither an orphan message nor partial claims when an upload is claimed after validation', async () => {
    const { sqlite, d1, db } = setup(db => {
      db.prepare("UPDATE file_attachments SET message_id = 'winner' WHERE id = 'scoped'").run();
    });
    await expect(insertMessageWithAttachments(d1, db, message, ['free', 'scoped'], 'agent-1'))
      .rejects.toThrow('no longer available');
    expect(sqlite.prepare('SELECT id FROM messages').all()).toEqual([]);
    expect(sqlite.prepare("SELECT id, message_id FROM file_attachments WHERE id IN ('free','scoped') ORDER BY id").all())
      .toEqual([{ id: 'free', message_id: null }, { id: 'scoped', message_id: 'winner' }]);
  });

  it.each([
    [['img-1', 'img-2'], 'file', 'image'],
    [['img-1', 'pdf-1'], 'file', 'file'],
    [['pdf-1'], 'file', 'file'],
    [['img-1'], 'text', 'text'],
  ])('stores attachments %j sent as %s with message_type %s', async (ids, sent, expected) => {
    const { sqlite, d1, db } = setup();
    await insertMessageWithAttachments(d1, db, { ...message, messageType: sent } as typeof message, ids, 'agent-1');
    expect(sqlite.prepare('SELECT message_type FROM messages').get()).toEqual({ message_type: expected });
  });

  it('sends attachments when a messages INSERT trigger also writes conversations (migration 0071)', async () => {
    const { sqlite, d1, db } = setup();
    sqlite.exec(`
      CREATE TABLE conversations (id TEXT PRIMARY KEY, last_agent_message_at TEXT);
      INSERT INTO conversations VALUES ('conv-1', NULL);
      CREATE TRIGGER trg_messages_marker_agent_insert AFTER INSERT ON messages
      WHEN NEW.sender_type IN ('agent', 'system') AND NEW.deleted_at IS NULL
      BEGIN
        UPDATE conversations SET last_agent_message_at = NEW.created_at WHERE id = NEW.conversation_id;
      END;
    `);
    await insertMessageWithAttachments(d1, db, { ...message, createdAt: '2026-11-10T00:25:56.534Z' } as typeof message,
      ['pdf-1'], 'agent-1');
    expect(sqlite.prepare("SELECT message_id FROM file_attachments WHERE id = 'pdf-1'").get())
      .toEqual({ message_id: 'new-message' });
  });

  it('preserves ordinary messages without attachments', async () => {
    const { sqlite, d1, db } = setup();
    await insertMessageWithAttachments(d1, db, message, [], 'agent-1');
    expect(sqlite.prepare('SELECT id FROM messages').all()).toEqual([{ id: 'new-message' }]);
  });
});

describe('retrying a failed message replaces it exactly once', () => {
  const failedRow = (sqlite: Database.Database, overrides: Record<string, unknown> = {}) => {
    const row = { id: 'old', conversation_id: 'conv-1', sender_type: 'agent', delivery_status: 'failed',
      metadata: '{"error":"LINE API error"}', ...overrides };
    sqlite.prepare(`INSERT INTO messages (${Object.keys(row).join(', ')})
      VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
  };
  const ids = (sqlite: Database.Database) =>
    sqlite.prepare('SELECT id FROM messages ORDER BY id').all().map(row => (row as { id: string }).id);
  const metadataOf = (sqlite: Database.Database, id: string) =>
    JSON.parse((sqlite.prepare('SELECT metadata FROM messages WHERE id = ?').get(id) as { metadata: string }).metadata) as unknown;

  it('stores the resend, marks the old row, and rejects the same retry again', async () => {
    const { sqlite, d1, db } = setup();
    failedRow(sqlite);
    await insertMessageWithAttachments(d1, db, message, [], 'agent-1', 'old');
    expect(metadataOf(sqlite, 'old')).toEqual({ error: 'LINE API error', retriedBy: 'new-message' });

    await expect(insertMessageWithAttachments(d1, db, { ...message, id: 'again' }, [], 'agent-1', 'old'))
      .rejects.toMatchObject({ status: 409 });
    expect(ids(sqlite)).toEqual(['new-message', 'old']);
  });

  it('stores nothing when another tab claims the row just before the batch', async () => {
    const { sqlite, d1, db } = setup(raw => {
      raw.prepare(`UPDATE messages SET metadata = '{"retriedBy":"winner"}' WHERE id = 'old'`).run();
    });
    failedRow(sqlite);
    await expect(insertMessageWithAttachments(d1, db, message, ['free'], 'agent-1', 'old'))
      .rejects.toMatchObject({ status: 409 });
    expect(ids(sqlite)).toEqual(['old']);
    expect(sqlite.prepare("SELECT message_id FROM file_attachments WHERE id = 'free'").get())
      .toEqual({ message_id: null });
  });

  it.each([
    { conversation_id: 'conv-2' }, { sender_type: 'customer' }, { delivery_status: 'partial' },
    { delivery_status: 'sent' }, { delivery_status: 'pending' }, { deleted_at: '2026-01-01' }, { is_recalled: 1 },
  ])('refuses to replace a row with %j', async overrides => {
    const { sqlite, d1, db } = setup();
    failedRow(sqlite, overrides);
    await expect(insertMessageWithAttachments(d1, db, message, [], 'agent-1', 'old'))
      .rejects.toMatchObject({ status: 409 });
    expect(ids(sqlite)).toEqual(['old']);
  });

  it('leaves the old row retryable when the resend is not stored', async () => {
    const { sqlite, d1, db } = setup(raw => {
      raw.prepare("UPDATE file_attachments SET message_id = 'winner' WHERE id = 'free'").run();
    });
    failedRow(sqlite, { metadata: null });
    await expect(insertMessageWithAttachments(d1, db, message, ['free'], 'agent-1', 'old'))
      .rejects.toMatchObject({ status: 400 });
    expect(sqlite.prepare("SELECT metadata FROM messages WHERE id = 'old'").get()).toEqual({ metadata: null });
  });
});
