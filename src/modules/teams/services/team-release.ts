// Deleting a team releases what belonged to it: members leave, conversations return to the shared pool.
// What was released is recorded in the activity, so restoring the team puts it back.

import type { Bindings } from '@/types'
import { WebSocketBroadcastService } from '@/services/websocket-broadcast-service'
import { nowISO } from '@/utils/timestamp'

export interface ReleasedMember { agentId: string; roleInTeam: string | null; isPrimary: number | null; joinedAt: string | null }
export interface ReleasedConversation { id: string; status: string }

/** shortcut: at most this many live updates per delete/restore (Worker subrequest limit); raise it when a team holds more open conversations. */
const MAX_ANNOUNCED = 200

export async function readTeamHoldings(db: D1Database, teamId: number) {
  const [members, conversations] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT agent_id AS agentId, role_in_team AS roleInTeam, is_primary AS isPrimary, joined_at AS joinedAt
                  FROM agent_teams WHERE team_id = ? ORDER BY id`).bind(teamId),
    db.prepare('SELECT id, status FROM conversations WHERE assigned_team_id = ? ORDER BY id').bind(teamId)
  ])
  return {
    members: (members?.results ?? []) as unknown as ReleasedMember[],
    conversations: (conversations?.results ?? []) as unknown as ReleasedConversation[]
  }
}

const primaryIds = (members: Pick<ReleasedMember, 'agentId' | 'isPrimary'>[]) => JSON.stringify(members.filter(m => m.isPrimary).map(m => m.agentId))

/** Run after deleting memberships: for those that were primary, another remaining team takes its place. */
export function promoteNextTeam(db: D1Database, removed: Pick<ReleasedMember, 'agentId' | 'isPrimary'>[]): D1PreparedStatement {
  return db.prepare(`UPDATE agent_teams SET is_primary = 1
                      WHERE id IN (SELECT MIN(id) FROM agent_teams WHERE agent_id IN (SELECT value FROM json_each(?)) GROUP BY agent_id)`)
    .bind(primaryIds(removed))
}

export function releaseTeam(db: D1Database, teamId: number, members: ReleasedMember[], now: string): D1PreparedStatement[] {
  return [
    db.prepare('DELETE FROM agent_teams WHERE team_id = ?').bind(teamId),
    promoteNextTeam(db, members),
    db.prepare(`UPDATE conversations
                   SET assigned_team_id = NULL, status = CASE WHEN status = 'assigned' THEN 'active' ELSE status END, updated_at = ?
                 WHERE assigned_team_id = ?`).bind(now, teamId)
  ]
}

/** Members deleted since stay out, and a conversation assigned to another team since stays there. */
export function returnToTeam(
  db: D1Database,
  teamId: number,
  members: ReleasedMember[],
  conversations: ReleasedConversation[]
): D1PreparedStatement[] {
  return [
    db.prepare('UPDATE agent_teams SET is_primary = 0 WHERE agent_id IN (SELECT value FROM json_each(?))').bind(primaryIds(members)),
    db.prepare(`INSERT INTO agent_teams (agent_id, team_id, role_in_team, is_primary, joined_at)
                SELECT a.id, ?, json_extract(j.value, '$.roleInTeam'), json_extract(j.value, '$.isPrimary'), json_extract(j.value, '$.joinedAt')
                  FROM json_each(?) j JOIN agents a ON a.id = json_extract(j.value, '$.agentId') AND a.deleted_at IS NULL
                 WHERE NOT EXISTS (SELECT 1 FROM agent_teams t WHERE t.agent_id = a.id AND t.team_id = ?)`)
      .bind(teamId, JSON.stringify(members), teamId),
    db.prepare(`UPDATE conversations
                   SET assigned_team_id = ?, updated_at = ?,
                       status = CASE WHEN status = 'active' AND id IN (SELECT value FROM json_each(?)) THEN 'assigned' ELSE status END
                 WHERE assigned_team_id IS NULL AND id IN (SELECT value FROM json_each(?))`)
      .bind(
        teamId, nowISO(),
        JSON.stringify(conversations.filter(c => c.status === 'assigned').map(c => c.id)),
        JSON.stringify(conversations.map(c => c.id))
      )
  ]
}

/** Tell open clients, and re-check who may keep a socket open on each conversation. Closed ones are not on screen lists. */
export async function announceTeamConversations(
  env: Bindings,
  conversations: ReleasedConversation[],
  team: { id: number; name: string; assigned: boolean },
  userId: string
): Promise<void> {
  const service = new WebSocketBroadcastService(env)
  const open = conversations.filter(c => c.status !== 'closed').slice(0, MAX_ANNOUNCED)
  await Promise.allSettled(open.map(({ id, status }) => service.broadcastConversationEvent({
    type: team.assigned ? 'conversation_assigned' : 'conversation_unassigned',
    conversationId: id,
    userId,
    data: {
      status: team.assigned ? status : 'active',
      ...(team.assigned
        ? { assignedTeamId: team.id, assignedTeamName: team.name }
        : { previousTeamId: team.id, previousTeamName: team.name }),
      timestamp: nowISO()
    }
  })))
}
