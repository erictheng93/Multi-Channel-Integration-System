import type { AgentTeamMembership } from '@/types'
import type { useTeamStore } from '@/stores/team'

export interface MemberEdit {
  profile?: { name?: string; email?: string; role?: 'admin' | 'agent' }
  add?: Array<{ teamId: number; teamName?: string }>
  remove?: number[]
  primary?: number
  /** Memberships loaded by the editor; empty when not loaded, then the store's are used */
  knownTeams?: AgentTeamMembership[]
}

/**
 * Writes a member edit to the store before the server answers.
 * Each returned undo reverts one operation, and only where the store still holds our value.
 */
export function applyMemberEdit(store: ReturnType<typeof useTeamStore>, memberId: string, edit: MemberEdit) {
  const find = () => store.members?.find(m => m.id === memberId)
  const member = find()
  const profile = { ...edit.profile }
  const previous = { name: member?.name, email: member?.email, role: member?.role }
  const hadTeams = member?.teams !== undefined
  const base = edit.knownTeams?.length ? edit.knownTeams : member?.teams ?? []
  const added = (edit.add ?? []).filter(a => !base.some(t => t.teamId === a.teamId))
  const removed = base.filter(t => edit.remove?.includes(t.teamId))
  const previousPrimary = base.find(t => t.isPrimary)?.teamId

  let next = base.filter(t => !edit.remove?.includes(t.teamId))
  for (const { teamId, teamName } of added) {
    next = [...next, { teamId, teamName, roleInTeam: 'member', isPrimary: next.length === 0 }]
  }
  if (edit.primary !== undefined) {
    next = next.map(t => ({ ...t, isPrimary: t.teamId === edit.primary }))
  }

  if (edit.profile) {
    store.updateMemberLocal(memberId, { displayName: profile.name, email: profile.email, role: profile.role })
  }
  if (added.length || removed.length || edit.primary !== undefined) {
    store.updateMemberLocal(memberId, { teams: next })
    added.forEach(a => store.shiftMemberCount(a.teamId, 1))
    removed.forEach(t => store.shiftMemberCount(t.teamId, -1))
  }

  return {
    teamName: (teamId: number) =>
      [...base, ...added].find(t => t.teamId === teamId)?.teamName || `團隊 #${teamId}`,
    undoProfile() {
      const current = find()
      if (!current) {return}
      if (profile.name !== undefined && current.name === profile.name) {current.name = previous.name}
      if (profile.email !== undefined && current.email === profile.email) {current.email = previous.email}
      if (profile.role !== undefined && previous.role && current.role === profile.role) {current.role = previous.role}
    },
    undoAdd(teamId: number) {
      const current = find()
      if (!current?.teams?.some(t => t.teamId === teamId) || !added.some(a => a.teamId === teamId)) {return}
      const teams = current.teams.filter(t => t.teamId !== teamId)
      current.teams = teams.length || hadTeams ? teams : undefined
      store.shiftMemberCount(teamId, -1)
    },
    undoRemove(teamId: number) {
      const current = find()
      const membership = removed.find(t => t.teamId === teamId)
      if (!current || !membership || current.teams?.some(t => t.teamId === teamId)) {return}
      const teams = [...(current.teams ?? [])]
      teams.splice(base.indexOf(membership), 0, membership)
      current.teams = teams
      store.shiftMemberCount(teamId, 1)
    },
    undoPrimary() {
      const current = find()
      if (!current?.teams?.some(t => t.teamId === edit.primary && t.isPrimary)) {return}
      current.teams = current.teams.map(t => ({ ...t, isPrimary: t.teamId === previousPrimary }))
    }
  }
}
