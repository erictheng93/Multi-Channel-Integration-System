// Replaying the originalData of a batch edit must restore the previous team memberships.

import Database from 'better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { describe, expect, it, vi } from 'vitest';
import { agents, agentTeams, teams } from '@/db/schema';
import { MemberService } from '@/modules/teams/services/member-service';
import { d1Of } from '../helpers/sqlite-d1';

vi.mock('@/services/websocket-access-revocation', () => ({ revalidateWebSocketAccess: vi.fn() }));

describe('batch member edit undo', () => {
  it('removes the added teams and keeps the ones the member already had', async () => {
    const sqlite = new Database(':memory:');
    for (const table of [agents, agentTeams, teams]) {
      const { name, columns } = getTableConfig(table);
      sqlite.exec(`CREATE TABLE ${name} (${columns.map((c) => `"${c.name}" ${c.getSQLType()}${c.primary ? ' PRIMARY KEY' : ''}`).join(', ')})`);
    }
    sqlite.exec(`
      INSERT INTO agents (id, display_name, role) VALUES ('a1', 'A1', 'agent');
      INSERT INTO agent_teams (agent_id, team_id, is_primary) VALUES ('a1', 1, 1), ('a1', 2, 0);
    `);
    const db = d1Of(sqlite);
    const service = new MemberService(db);
    const teamIds = () => (sqlite.prepare('SELECT team_id AS id FROM agent_teams ORDER BY team_id').all() as Array<{ id: number }>)
      .map((row) => row.id);

    const edit = await service.batchEditMembers([{ memberId: 'a1', teamChanges: { add: [2, 3], remove: [1] } }], 'admin', db);
    expect(teamIds()).toEqual([2, 3]);

    await service.batchEditMembers(edit.originalData, 'admin', db);
    expect(teamIds()).toEqual([1, 2]);
  });
});
