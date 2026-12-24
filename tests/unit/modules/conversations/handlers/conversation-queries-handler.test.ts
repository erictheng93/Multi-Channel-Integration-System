import Database from 'better-sqlite3';
import { Hono, type Context, type Next } from 'hono';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import type { SQL } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bindings } from '@/types';
import { MIGRATION_SENT_UNREAD, readMigration } from '@tests/helpers/sqlite-d1';

const handlerMocks = vi.hoisted(() => ({
  createDbClient: vi.fn(),
}));

vi.mock('@/middleware/auth', () => ({
  jwtAuth: vi.fn(async (c: Context, next: Next) => {
    c.set('user', {
      id: 'agent-1',
      username: 'agent',
      role: 'agent',
    });
    return next();
  }),
}));

vi.mock('@/services/permission-service', () => ({
  PermissionService: {},
}));

vi.mock('@/db/drizzle-factory', () => ({
  createDbClient: handlerMocks.createDbClient,
}));

vi.mock('@/utils/timestamp', () => ({
  nowISO: vi.fn(() => '2026-07-21T12:00:00Z'),
}));

import conversationQueriesHandler, {
  createConversationUnreadCountQuery,
} from '@/modules/conversations/handlers/conversation-queries';

function makeApp(env: Bindings) {
  const app = new Hono<{ Bindings: Bindings }>();
  app.route('/api/conversations', conversationQueriesHandler);
  return {
    request: (path: string) => app.request(path, undefined, env),
  };
}

function createSelectChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  for (const method of ['from', 'leftJoin', 'innerJoin', 'where', 'orderBy', 'limit', 'offset']) {
    chain[method] = vi.fn(() => chain);
  }
  chain.then = (resolve: (value: unknown[]) => void, reject?: (error: unknown) => void) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

function createConversationRows(count: number, startIndex = 1) {
  return Array.from({ length: count }, (_, index) => {
    const conversationIndex = startIndex + index;
    const id = `conv-${conversationIndex}`;
    return {
      conversations: {
        id,
        customerId: conversationIndex,
        assignedTeamId: null,
        status: 'active',
        priority: 'medium',
        firstResponseAt: null,
        closedAt: null,
        lastMessageAt: `2026-07-21T${String(index % 24).padStart(2, '0')}:00:00Z`,
        lastReadAt: null,
        markedUnreadAt: null,
        createdAt: '2026-07-20T00:00:00Z',
        updatedAt: `2026-07-21T${String(index % 24).padStart(2, '0')}:00:00Z`,
        deletedAt: null,
      },
      customers: {
        id: conversationIndex,
        displayName: `Customer ${conversationIndex}`,
        platform: 'line',
        platformUserId: `line-${conversationIndex}`,
        avatarUrl: null,
        createdAt: '2026-07-20T00:00:00Z',
      },
      teams: null,
    };
  });
}

function createMockDrizzle(selectResults: unknown[][]) {
  const chains: Record<string, unknown>[] = [];
  return {
    chains,
    select: vi.fn(() => {
      const chain = createSelectChain(selectResults.shift() ?? []);
      chains.push(chain);
      return chain;
    }),
    selectDistinct: vi.fn(() => createSelectChain([])),
  };
}

function createMockD1() {
  const calls: Array<{ query: string; params: unknown[] }> = [];
  return {
    calls,
    db: {
      prepare: vi.fn((query: string) => ({
        bind: vi.fn((...params: unknown[]) => {
          calls.push({ query, params });
          return {
            all: vi.fn(async () => ({ results: [] })),
            first: vi.fn(async () => null),
          };
        }),
      })),
    } as unknown as D1Database,
  };
}

// The conversations table deliberately has NO last_read_at column here: read
// state moved to conversation_read_states in Migration 0060, so if the query
// ever reaches for the retired global column again this fixture fails loudly
// instead of silently returning everyone the same counts.
function createSqliteDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'active',
      unread_floor_at TEXT,
      last_agent_message_at TEXT
    );
    CREATE TABLE conversation_read_states (
      agent_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      last_read_at TEXT,
      marked_unread_at TEXT,
      PRIMARY KEY (agent_id, conversation_id)
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      sender_type TEXT NOT NULL,
      metadata TEXT,
      is_sent INTEGER DEFAULT 1,
      is_recalled INTEGER DEFAULT 0,
      deleted_at TEXT,
      created_at TEXT NOT NULL
    );
  `);
  db.exec(readMigration(MIGRATION_SENT_UNREAD)); // maintains last_agent_message_at
  return db;
}

function insertConversation(db: Database.Database, id: string, status = 'active') {
  db.prepare('INSERT INTO conversations (id, status) VALUES (?, ?)').run(id, status);
}

function insertReadState(
  db: Database.Database,
  agentId: string,
  conversationId: string,
  lastReadAt: string | null = null,
  markedUnreadAt: string | null = null
) {
  db.prepare(`
    INSERT INTO conversation_read_states (agent_id, conversation_id, last_read_at, marked_unread_at)
    VALUES (?, ?, ?, ?)
  `).run(agentId, conversationId, lastReadAt, markedUnreadAt);
}

function insertMessage(
  db: Database.Database,
  id: string,
  conversationId: string,
  senderType: 'customer' | 'agent' | 'system',
  createdAt: string,
  deletedAt: string | null = null
) {
  db.prepare(`
    INSERT INTO messages (id, conversation_id, sender_type, created_at, deleted_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, conversationId, senderType, createdAt, deletedAt);
}

// Binding order mirrors production: every conversation id, then the agent id.
function unreadRows(db: Database.Database, ids: string[], agentId = 'agent-1') {
  const query = createConversationUnreadCountQuery(ids);
  return db.prepare(query).all(...ids, agentId) as Array<{
    conversationId: string;
    unreadCount: number;
    manuallyUnread: number;
  }>;
}

describe('conversation unread count SQL', () => {
  it('covers unread threshold edge cases and returns a row for every id in the chunk', () => {
    const db = createSqliteDb();

    insertConversation(db, 'no-agent');
    insertMessage(db, 'm1', 'no-agent', 'customer', '2026-07-21T10:00:00Z');
    insertMessage(db, 'm2', 'no-agent', 'customer', '2026-07-21T11:00:00Z');

    insertConversation(db, 'no-last-read');
    insertMessage(db, 'm3', 'no-last-read', 'agent', '2026-07-21T10:00:00Z');
    insertMessage(db, 'm4', 'no-last-read', 'customer', '2026-07-21T11:00:00Z');

    insertConversation(db, 'agent-later');
    insertReadState(db, 'agent-1', 'agent-later', '2026-07-21T09:00:00Z');
    insertMessage(db, 'm5', 'agent-later', 'agent', '2026-07-21T10:00:00Z');
    insertMessage(db, 'm6', 'agent-later', 'customer', '2026-07-21T10:30:00Z');

    insertConversation(db, 'read-later');
    insertReadState(db, 'agent-1', 'read-later', '2026-07-21T11:00:00Z');
    insertMessage(db, 'm7', 'read-later', 'agent', '2026-07-21T10:00:00Z');
    insertMessage(db, 'm8', 'read-later', 'customer', '2026-07-21T10:30:00Z');
    insertMessage(db, 'm9', 'read-later', 'customer', '2026-07-21T11:30:00Z');

    insertConversation(db, 'deleted-customer');
    insertMessage(db, 'm10', 'deleted-customer', 'customer', '2026-07-21T10:00:00Z', '2026-07-21T10:05:00Z');
    insertMessage(db, 'm11', 'deleted-customer', 'customer', '2026-07-21T11:00:00Z');

    insertConversation(db, 'system-threshold');
    insertMessage(db, 'm12', 'system-threshold', 'system', '2026-07-21T10:00:00Z');
    insertMessage(db, 'm13', 'system-threshold', 'customer', '2026-07-21T09:00:00Z');
    insertMessage(db, 'm14', 'system-threshold', 'customer', '2026-07-21T11:00:00Z');

    insertConversation(db, 'same-timestamp');
    insertMessage(db, 'm15', 'same-timestamp', 'agent', '2026-07-21T10:00:00Z');
    insertMessage(db, 'm16', 'same-timestamp', 'customer', '2026-07-21T10:00:00Z');
    insertMessage(db, 'm17', 'same-timestamp', 'customer', '2026-07-21T10:00:01Z');

    const fillerIds = Array.from({ length: 91 }, (_, index) => `filler-${index + 1}`);
    for (const id of fillerIds) {
      insertConversation(db, id);
    }

    const rows = unreadRows(db, [
      'no-agent',
      'no-last-read',
      'agent-later',
      'read-later',
      'deleted-customer',
      'system-threshold',
      'same-timestamp',
      ...fillerIds,
    ]);
    const counts = new Map(rows.map(row => [row.conversationId, Number(row.unreadCount)]));

    expect(counts.get('no-agent')).toBe(2);
    expect(counts.get('no-last-read')).toBe(1);
    expect(counts.get('agent-later')).toBe(1);
    expect(counts.get('read-later')).toBe(1);
    expect(counts.get('deleted-customer')).toBe(1);
    expect(counts.get('system-threshold')).toBe(1);
    expect(counts.get('same-timestamp')).toBe(1);
    // Every conversation in the chunk comes back now — manuallyUnread has to
    // reach the caller even when the derived count is 0 — so fillers are
    // present but must all count zero.
    const fillerRows = rows.filter(row => row.conversationId.startsWith('filler-'));
    expect(fillerRows).toHaveLength(91);
    expect(fillerRows.every(row => Number(row.unreadCount) === 0)).toBe(true);
  });

  // Closed conversations reopen on the next inbound message, so their unread
  // count is 0 for every agent, including a manual unread override.
  it('counts a closed conversation as 0 unread for every agent', () => {
    const db = createSqliteDb();
    insertConversation(db, 'closed', 'closed');
    insertMessage(db, 'm1', 'closed', 'customer', '2026-07-21T10:00:00Z');
    insertReadState(db, 'agent-2', 'closed', null, '2026-07-21T11:00:00Z');

    for (const agentId of ['agent-1', 'agent-2']) {
      const [row] = unreadRows(db, ['closed'], agentId);
      expect(Number(row?.unreadCount)).toBe(0);
      expect(Number(row?.manuallyUnread)).toBe(0);
    }
  });

  // Closing records unread_floor_at and reopening keeps it, so the backlog that
  // was pending at close time stays read; only newer messages count.
  it('does not resurrect the pre-close backlog when a conversation reopens', () => {
    const db = createSqliteDb();
    insertConversation(db, 'reopened', 'active');
    db.prepare('UPDATE conversations SET unread_floor_at = ? WHERE id = ?').run('2026-07-21T12:00:00Z', 'reopened');
    insertMessage(db, 'old1', 'reopened', 'customer', '2026-07-21T10:00:00Z');
    insertMessage(db, 'old2', 'reopened', 'customer', '2026-07-21T11:00:00Z');
    insertMessage(db, 'new1', 'reopened', 'customer', '2026-07-21T13:00:00Z');

    const [row] = unreadRows(db, ['reopened'], 'agent-1');
    expect(Number(row?.unreadCount)).toBe(1);
  });

  // The whole point of Migration 0060: two agents looking at the same
  // conversation must get their own answer.
  it('gives each agent an independent unread count for the same conversation', () => {
    const db = createSqliteDb();

    insertConversation(db, 'shared');
    insertMessage(db, 'c1', 'shared', 'customer', '2026-07-21T10:00:00Z');
    insertMessage(db, 'c2', 'shared', 'customer', '2026-07-21T11:00:00Z');

    // agent-1 has read up to 10:30, agent-2 has never opened it.
    insertReadState(db, 'agent-1', 'shared', '2026-07-21T10:30:00Z');

    const forAgent1 = unreadRows(db, ['shared'], 'agent-1');
    const forAgent2 = unreadRows(db, ['shared'], 'agent-2');

    expect(Number(forAgent1[0]?.unreadCount)).toBe(1);
    expect(Number(forAgent2[0]?.unreadCount)).toBe(2);
  });

  // Decision A-1: the last-agent-reply half of the threshold stays global, so
  // one agent answering the customer clears the badge for everyone. Only the
  // "have I personally seen it" half is per-agent.
  it('lets any agent reply clear the derived count for every agent', () => {
    const db = createSqliteDb();

    insertConversation(db, 'answered');
    insertMessage(db, 'c3', 'answered', 'customer', '2026-07-21T10:00:00Z');
    insertMessage(db, 'a1', 'answered', 'agent', '2026-07-21T10:05:00Z');

    // Neither agent has a read-state row at all.
    expect(Number(unreadRows(db, ['answered'], 'agent-1')[0]?.unreadCount)).toBe(0);
    expect(Number(unreadRows(db, ['answered'], 'agent-2')[0]?.unreadCount)).toBe(0);
  });

  // The manual override is per-agent too: one agent flagging a conversation
  // unread must not raise a badge on anyone else.
  it('reports the manual unread override only for the agent that set it', () => {
    const db = createSqliteDb();

    insertConversation(db, 'flagged');
    insertMessage(db, 'c4', 'flagged', 'customer', '2026-07-21T10:00:00Z');
    insertMessage(db, 'a2', 'flagged', 'agent', '2026-07-21T10:05:00Z');

    insertReadState(db, 'agent-1', 'flagged', null, '2026-07-21T12:00:00Z');

    const forAgent1 = unreadRows(db, ['flagged'], 'agent-1');
    const forAgent2 = unreadRows(db, ['flagged'], 'agent-2');

    expect(Number(forAgent1[0]?.manuallyUnread)).toBe(1);
    expect(Number(forAgent2[0]?.manuallyUnread)).toBe(0);
    // Derived count is 0 for both — the floor to 1 is applied by the handler.
    expect(Number(forAgent1[0]?.unreadCount)).toBe(0);
  });
});

describe('conversation list pagination', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('enriches only the requested page of conversations', async () => {
    // Two selects now, in the order the handler builds them: the page query,
    // then the COUNT over the same predicate. The page returns only pageSize
    // rows because LIMIT/OFFSET are in the SQL, not an Array.slice() after it.
    const mockDrizzle = createMockDrizzle([
      createConversationRows(50),
      [{ value: 120 }],
    ]);
    handlerMocks.createDbClient.mockReturnValue(mockDrizzle);

    const d1 = createMockD1();
    const response = await makeApp({ DB: d1.db } as unknown as Bindings)
      .request('/api/conversations?page=1&pageSize=50');
    const body = await response.json() as {
      success: boolean;
      data: { items: unknown[]; total: number; page: number; pageSize: number };
    };

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.items).toHaveLength(50);
    expect(body.data.total).toBe(120);
    expect(body.data.page).toBe(1);
    expect(body.data.pageSize).toBe(50);

    const latestMessageCall = d1.calls.find(call => call.query.includes('MAX(created_at) as max_created_at'));
    const unreadCall = d1.calls.find(call => call.query.includes('WITH ids(id) AS'));

    expect(latestMessageCall?.params).toHaveLength(50);
    // 50 conversation ids + the agent id that scopes conversation_read_states
    expect(unreadCall?.params).toHaveLength(51);
  });

  it('asks the database for the page instead of slicing a full fetch', async () => {
    const mockDrizzle = createMockDrizzle([
      createConversationRows(20, 41),
      [{ value: 120 }],
    ]);
    handlerMocks.createDbClient.mockReturnValue(mockDrizzle);

    const d1 = createMockD1();
    const response = await makeApp({ DB: d1.db } as unknown as Bindings)
      .request('/api/conversations?page=3&pageSize=20');

    expect(response.status).toBe(200);

    // Chain 0 is the page query, chain 1 the COUNT. Regression guard for issue
    // #23: revert the pushdown to Array.slice() and no chain carries these.
    const pageChain = mockDrizzle.chains[0];
    expect(pageChain?.limit).toHaveBeenCalledWith(20);
    expect(pageChain?.offset).toHaveBeenCalledWith(40);
  });

  it('unassigned=true adds IS NULL on top of the visibility condition; teamId=0 adds nothing useful', async () => {
    const whereSql = async (qs: string): Promise<string> => {
      const mockDrizzle = createMockDrizzle([createConversationRows(1), [{ value: 1 }]]);
      handlerMocks.createDbClient.mockReturnValue(mockDrizzle);
      const d1 = createMockD1();
      const res = await makeApp({ DB: d1.db } as unknown as Bindings).request(`/api/conversations?page=1&${qs}`);
      expect(res.status).toBe(200);
      const where = mockDrizzle.chains[0]?.where as ReturnType<typeof vi.fn>;
      return new SQLiteSyncDialect().sqlToQuery(where.mock.calls[0]?.[0] as SQL).sql;
    };

    const plain = await whereSql('scope=open');
    const unassigned = await whereSql('scope=open&unassigned=true');
    // Visibility (agent with no teams) already contributes one IS NULL; the filter adds a second, ANDed.
    const nullCount = (q: string) => (q.match(/"assigned_team_id" is null/gi) ?? []).length;
    expect(nullCount(unassigned)).toBe(nullCount(plain) + 1);
    expect(await whereSql('scope=open&unassigned=false')).toBe(plain);
  });

  // D1 rejects a statement with more than 100 bound parameters: an unpaginated list larger than
  // one chunk must be split, and every conversation still enriched.
  it('splits the per-conversation lookups into chunks of at most 90 ids', async () => {
    const mockDrizzle = createMockDrizzle([createConversationRows(185)]);
    handlerMocks.createDbClient.mockReturnValue(mockDrizzle);

    const d1 = createMockD1();
    const response = await makeApp({ DB: d1.db } as unknown as Bindings).request('/api/conversations');

    expect(response.status).toBe(200);
    const latest = d1.calls.filter(call => call.query.includes('MAX(created_at) as max_created_at'));
    const unread = d1.calls.filter(call => call.query.includes('WITH ids(id) AS'));
    expect(latest.map(call => call.params.length)).toEqual([90, 90, 5]);
    expect(unread.map(call => call.params.length)).toEqual([91, 91, 6]);
    expect(new Set(latest.flatMap(call => call.params)).size).toBe(185);
  });

  it('does not limit the query when the caller sends no pagination params', async () => {
    const mockDrizzle = createMockDrizzle([
      createConversationRows(7),
    ]);
    handlerMocks.createDbClient.mockReturnValue(mockDrizzle);

    const d1 = createMockD1();
    const response = await makeApp({ DB: d1.db } as unknown as Bindings)
      .request('/api/conversations');
    const body = await response.json() as { data: unknown[] };

    expect(response.status).toBe(200);
    // Unpaginated callers still get a bare array of every visible conversation.
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data).toHaveLength(7);
    expect(mockDrizzle.select).toHaveBeenCalledTimes(1);
    expect(mockDrizzle.chains[0]?.limit).not.toHaveBeenCalled();
  });
});

describe('GET /conversations/stats unreadConversations', () => {
  // Runs the real /stats SQL against sqlite through a D1-shaped adapter.
  function createStatsEnv(db: Database.Database) {
    return {
      DB: {
        prepare: (query: string) => ({
          bind: (...params: unknown[]) => ({
            first: async () => db.prepare(query).get(...params) ?? null,
            all: async () => ({ results: db.prepare(query).all(...params) }),
          }),
        }),
      } as unknown as D1Database,
    } as unknown as Bindings;
  }

  function createStatsDb() {
    const db = createSqliteDb();
    db.exec('ALTER TABLE conversations ADD COLUMN assigned_team_id INTEGER;');
    return db;
  }

  it('counts conversations, not messages, and honours the manual unread flag', async () => {
    const db = createStatsDb();
    for (const id of ['many', 'one', 'read', 'manual']) {
      db.prepare("INSERT INTO conversations (id, status) VALUES (?, 'active')").run(id);
    }
    // 'many' has 3 unread customer messages, 'one' has 1, 'read' was answered by an agent
    for (const [i, ts] of ['2026-07-01T01', '2026-07-01T02', '2026-07-01T03'].entries()) {
      insertMessage(db, `many-${i}`, 'many', 'customer', ts);
    }
    insertMessage(db, 'one-0', 'one', 'customer', '2026-07-01T01');
    insertMessage(db, 'read-0', 'read', 'customer', '2026-07-01T01');
    insertMessage(db, 'read-1', 'read', 'agent', '2026-07-01T02');
    insertMessage(db, 'manual-0', 'manual', 'customer', '2026-07-01T01');
    insertMessage(db, 'manual-1', 'manual', 'agent', '2026-07-01T02');
    insertReadState(db, 'agent-1', 'manual', null, '2026-07-01T03');

    const response = await makeApp(createStatsEnv(db)).request('/api/conversations/stats');
    const body = await response.json() as { data: { unreadCount: number; unreadConversations: number } };

    expect(response.status).toBe(200);
    // messages: many(3) + one(1) + manual floor(1) = 5; conversations: many, one, manual = 3
    expect(body.data.unreadCount).toBe(5);
    expect(body.data.unreadConversations).toBe(3);
  });

  it('leaves closed conversations out of the unread totals', async () => {
    const db = createStatsDb();
    insertConversation(db, 'open');
    insertConversation(db, 'closed', 'closed');
    insertMessage(db, 'open-0', 'open', 'customer', '2026-07-01T01');
    insertMessage(db, 'closed-0', 'closed', 'customer', '2026-07-01T01');
    insertMessage(db, 'closed-1', 'closed', 'customer', '2026-07-01T02');
    insertReadState(db, 'agent-1', 'closed', null, '2026-07-01T03');

    const response = await makeApp(createStatsEnv(db)).request('/api/conversations/stats');
    const body = await response.json() as { data: { unreadCount: number; unreadConversations: number } };

    expect(body.data.unreadCount).toBe(1);
    expect(body.data.unreadConversations).toBe(1);
  });
});
