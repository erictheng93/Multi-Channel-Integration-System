import { describe, expect, it } from 'vitest'

import { checkTeamRoleAssignment } from '@modules/teams/services/agent-teams-service'

const lead = { id: 'l1', role: 'agent', teamRoles: { 1: 'lead' } } as any
const sup = { id: 's1', role: 'agent', teamRoles: { 1: 'supervisor' } } as any
const admin = { id: 'a', role: 'admin' } as any

describe('F26 checkTeamRoleAssignment', () => {
  it('lead may assign member only', () => {
    expect(checkTeamRoleAssignment(lead, 1, 'member', 'm1', 'member')).toBeNull()
    expect(checkTeamRoleAssignment(lead, 1, 'lead', 'm1', 'member')).not.toBeNull()
    expect(checkTeamRoleAssignment(lead, 1, 'supervisor', 'm1', 'member')).not.toBeNull()
  })
  it('no self change, no touching peers/superiors, no unknown roles', () => {
    expect(checkTeamRoleAssignment(sup, 1, 'member', 's1', 'supervisor')).not.toBeNull()
    expect(checkTeamRoleAssignment(sup, 1, 'member', 'l2', 'supervisor')).not.toBeNull()
    expect(checkTeamRoleAssignment(lead, 1, 'member', 'l2', 'lead')).not.toBeNull()
    expect(checkTeamRoleAssignment(sup, 1, 'owner', 'm1', 'member')).toBe('Invalid roleInTeam')
  })
  it('supervisor may assign lead; admin unrestricted', () => {
    expect(checkTeamRoleAssignment(sup, 1, 'lead', 'm1', 'member')).toBeNull()
    expect(checkTeamRoleAssignment(admin, 1, 'supervisor', 'l1', 'lead')).toBeNull()
  })
})
