// Bulk membership writes against a real database, with D1's 100 bound-parameter cap enforced.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { d1Of } from '@tests/helpers/sqlite-d1'

vi.mock('@/services/websocket-access-revocation', () => ({ revalidateWebSocketAccess: vi.fn() }))

import { AgentTeamsService } from '@modules/teams/services/agent-teams-service'
import { TeamService } from '@modules/teams/services/team-service'

let db: Database.Database
let d1: D1Database

function cappedD1(): D1Database {
  const inner = d1Of(db)
  return {
    ...inner,
    prepare: (query: string) => {
      const statement = inner.prepare(query)
      return {
        ...statement,
        bind: (...params: unknown[]) => {
          if (params.length > 100) throw new Error('D1_ERROR: too many SQL variables')
          return statement.bind(...params)
        }
      }
    }
  } as unknown as D1Database
}

const agentIds = Array.from({ length: 50 }, (_, i) => `agent-${i}`)
const rows = () => db.prepare('SELECT agent_id, team_id, is_primary FROM agent_teams ORDER BY agent_id, team_id').all()

beforeEach(() => {
  db = new Database(':memory:')
  db.exec(`CREATE TABLE agent_teams (id INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, team_id INTEGER NOT NULL,
    role_in_team TEXT, is_primary INTEGER DEFAULT 0, joined_at TEXT, created_at TEXT, UNIQUE (agent_id, team_id))`)
  d1 = cappedD1()
})

describe('bulk membership writes', () => {
  it('adds 50 members to a team', async () => {
    const result = await new AgentTeamsService(d1).addMembersToTeam(1, agentIds)

    expect(result.errors).toEqual([])
    expect(result.added).toHaveLength(50)
    expect(rows()).toHaveLength(50)
  })

  it('adds one agent to 20 teams', async () => {
    const teamIds = Array.from({ length: 20 }, (_, i) => i + 1)
    const result = await new AgentTeamsService(d1).addAgentToMultipleTeams('agent-0', teamIds)

    expect(result.errors).toEqual([])
    expect(rows()).toHaveLength(20)
  })

  it('bulk remove promotes another team only for agents who lost their primary', async () => {
    const insert = db.prepare('INSERT INTO agent_teams (agent_id, team_id, is_primary) VALUES (?, ?, ?)')
    insert.run('lost-primary', 1, 1)
    insert.run('lost-primary', 2, 0)
    insert.run('lost-primary', 3, 0)
    insert.run('kept-primary', 1, 0)
    insert.run('kept-primary', 2, 0)
    insert.run('kept-primary', 3, 1)

    const result = await new TeamService(d1).bulkRemoveMembers(1, ['lost-primary', 'kept-primary'])

    expect(result.failed).toEqual([])
    expect(rows()).toEqual([
      { agent_id: 'kept-primary', team_id: 2, is_primary: 0 },
      { agent_id: 'kept-primary', team_id: 3, is_primary: 1 },
      { agent_id: 'lost-primary', team_id: 2, is_primary: 1 },
      { agent_id: 'lost-primary', team_id: 3, is_primary: 0 }
    ])
  })
})
