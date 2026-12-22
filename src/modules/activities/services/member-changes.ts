// What a member operation changed, whichever endpoint did it: one entry per member and field
// ("<agentId>:role"), so a restore touches only those fields and a conflict names them.

import { createContextLogger } from '@/utils/logger'
import { reversibleDetails } from '../utils/reversible'

const log = createContextLogger('MemberChanges')

export const MEMBER_COLUMNS: Record<string, string> = {
  displayName: 'display_name', email: 'email', role: 'role', isActive: 'is_active', deletedAt: 'deleted_at'
}

export type MemberState = Record<string, unknown>

/** Agent ids are UUIDs or slugs; the field name after the last colon never contains one. */
export function splitMemberKey(key: string): { agentId: string; field: string } {
  const at = key.lastIndexOf(':')
  return { agentId: key.slice(0, at), field: key.slice(at + 1) }
}

/** Members that do not exist contribute no entries. */
export async function readMembers(db: D1Database, agentIds: string[]): Promise<MemberState> {
  const ids = JSON.stringify(agentIds)
  const [agents, teams] = await db.batch<Record<string, unknown>>([
    db.prepare('SELECT id, display_name, email, role, is_active, deleted_at FROM agents WHERE id IN (SELECT value FROM json_each(?))').bind(ids),
    db.prepare(`SELECT agent_id, team_id, role_in_team, is_primary, joined_at FROM agent_teams
                 WHERE agent_id IN (SELECT value FROM json_each(?)) ORDER BY team_id`).bind(ids)
  ])
  const state: MemberState = {}
  for (const agent of agents?.results ?? []) {
    for (const [field, column] of Object.entries(MEMBER_COLUMNS)) { state[`${agent.id}:${field}`] = agent[column] }
    state[`${agent.id}:teams`] = (teams?.results ?? [])
      .filter(row => row.agent_id === agent.id)
      .map(row => ({ teamId: row.team_id, roleInTeam: row.role_in_team, isPrimary: row.is_primary, joinedAt: row.joined_at }))
  }
  return state
}

/**
 * Call before the operation; call the returned function after it and spread the result into the
 * activity details. It never throws: a member operation must not fail because of its log.
 */
export async function trackMemberChanges(
  db: D1Database,
  agentIds: string[],
  options: { expiresInMs?: number } = {}
): Promise<() => Promise<Record<string, unknown>>> {
  const read = () => readMembers(db, agentIds).catch((error: unknown) => {
    log.error('Cannot record member state', {}, error as Error)
    return null
  })
  const before = await read()
  return async () => {
    const after = before && await read()
    if (!before || !after) return {}
    const changed = Object.keys(after).filter(key => key in before && JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    if (changed.length === 0) return {}
    const pick = (state: MemberState) => Object.fromEntries(changed.map(key => [key, state[key]]))
    return reversibleDetails({ restoreHandler: 'members.update', previousState: pick(before), newState: pick(after), ...options })
  }
}
