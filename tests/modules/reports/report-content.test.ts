import { describe, expect, it, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import type { Bindings } from '@/types';
import { ReportGeneratorService } from '@modules/reports/services/report-generator-service';
import type { ReportGenerationParams } from '@modules/reports/types/report-types';
import { d1Of } from '../../helpers/sqlite-d1';

let sqlite: Database.Database;

const query = (type: ReportGenerationParams['type'], filters?: ReportGenerationParams['filters']) =>
  new ReportGeneratorService({ DB: d1Of(sqlite) } as unknown as Bindings)['queryReportData']({
    type, title: 't', format: 'json', timeRange: 'custom', startDate: '2026-12-01', endDate: '2026-12-01', filters
  });

beforeEach(() => {
  sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE agents (id TEXT PRIMARY KEY, display_name TEXT);
    CREATE TABLE customers (id INTEGER PRIMARY KEY, platform TEXT);
    CREATE TABLE conversations (id TEXT PRIMARY KEY, customer_id INTEGER, assigned_team_id INTEGER, status TEXT, created_at TEXT);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, conversation_id TEXT, sender_type TEXT, agent_sender_id TEXT, message_type TEXT, created_at TEXT,
      deleted_at TEXT, is_recalled INTEGER DEFAULT 0, is_sent INTEGER DEFAULT 1, metadata TEXT);
    INSERT INTO agents VALUES ('a1', 'Amy');
    INSERT INTO customers VALUES (1, 'line'), (2, 'facebook');
    INSERT INTO conversations VALUES
      ('c1', 1, 10, 'active', '2026-12-01T01:00:00.000Z'),
      ('c2', 2, 20, 'closed', '2026-12-01T01:00:00.000Z');
    INSERT INTO messages (conversation_id, sender_type, agent_sender_id, message_type, created_at) VALUES
      ('c1', 'agent', 'a1', 'text', '2026-12-01T02:00:00.000Z'),
      ('c1', 'agent', 'a1', 'text', '2026-12-01T03:00:00.000Z'),
      ('c2', 'agent', 'a1', 'text', '2026-12-01T04:00:00.000Z');
  `);
});

describe('report contents', () => {
  it('counts distinct conversations per agent and reports no unmeasured metrics', async () => {
    const data = await query('agent_performance') as { agentMetrics: unknown[] };
    expect(data.agentMetrics).toEqual([{ agentId: 'a1', agentName: 'Amy', conversationsHandled: 2, messagesHandled: 3 }]);
    expect(Object.keys(await query('conversation_summary')).sort()).toEqual(
      ['activeConversations', 'completedConversations', 'period', 'totalConversations']
    );
  });

  it.each([
    ['team', { teamIds: ['10'] }],
    ['platform', { platforms: ['line'] }]
  ])('applies the %s filter to every report type', async (_name, filters) => {
    expect(await query('conversation_summary', filters)).toMatchObject({ totalConversations: 1 });
    expect(await query('message_statistics', filters)).toMatchObject({ summary: { totalMessages: 2 } });
    expect(await query('agent_performance', filters)).toMatchObject({ agentMetrics: [{ messagesHandled: 2 }] });
  });

  it('counts no deleted rows, and as agent work only delivered, unrecalled, non-broadcast replies', async () => {
    sqlite.exec(`
      INSERT INTO conversations VALUES ('c3', 1, 10, 'active', '2026-12-01T01:00:00.000Z');
      INSERT INTO messages (conversation_id, sender_type, agent_sender_id, message_type, created_at, deleted_at, is_recalled, is_sent, metadata) VALUES
        ('c3', 'agent', 'a1', 'text', '2026-12-01T05:00:00.000Z', '2026-12-01T06:00:00.000Z', 0, 1, NULL),
        ('c3', 'agent', 'a1', 'text', '2026-12-01T05:00:00.000Z', NULL, 1, 1, NULL),
        ('c3', 'agent', 'a1', 'text', '2026-12-01T05:00:00.000Z', NULL, 0, 0, NULL),
        ('c3', 'agent', 'a1', 'text', '2026-12-01T05:00:00.000Z', NULL, 0, 1, '{"broadcastId":"b1"}'),
        ('c3', 'customer', NULL, 'text', '2026-12-01T05:00:00.000Z', '2026-12-01T06:00:00.000Z', 0, 1, NULL),
        ('c3', 'customer', NULL, 'text', '2026-12-01T05:00:00.000Z', NULL, 1, 0, NULL);
    `);

    expect(await query('agent_performance')).toMatchObject({ agentMetrics: [{ conversationsHandled: 2, messagesHandled: 3 }] });
    expect(await query('message_statistics')).toMatchObject({ summary: { totalMessages: 4, agentMessages: 3, customerMessages: 1 } });
    expect(await query('conversation_summary', { agentIds: ['a1'] })).toMatchObject({ totalConversations: 2 });
  });

  it('applies the agent filter', async () => {
    expect(await query('conversation_summary', { agentIds: ['nobody'] })).toMatchObject({ totalConversations: 0 });
    expect(await query('message_statistics', { agentIds: ['nobody'] })).toMatchObject({ summary: { totalMessages: 0 } });
  });
});
