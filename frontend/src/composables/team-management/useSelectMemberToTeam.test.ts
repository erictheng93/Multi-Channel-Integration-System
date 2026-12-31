import { describe, expect, it, vi } from 'vitest'

const { batchAddMembersToTeam, showError } = vi.hoisted(() => ({
  batchAddMembersToTeam: vi.fn(),
  showError: vi.fn()
}))

vi.mock('@/api/team', () => ({ teamApi: { batchAddMembersToTeam } }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showSuccess: vi.fn(), showError }) }))

import { useSelectMemberToTeam } from './useSelectMemberToTeam'

function submit() {
  const select = useSelectMemberToTeam()
  select.targetTeamId.value = 1
  select.availableMembers.value = [
    { id: 'a', email: 'a', displayName: '小明', role: 'agent', isActive: true }
  ]
  select.selectedMemberIds.value = new Set(['a', 'b'])
  return select.submitAddMembers()
}

describe('submitAddMembers', () => {
  it.each(['rejected', 'thrown'])('asks to retry everything when the request is %s', async (kind) => {
    if (kind === 'thrown') {batchAddMembersToTeam.mockRejectedValue(new Error('x'))}
    else {batchAddMembersToTeam.mockResolvedValue({ success: false })}

    expect(await submit()).toEqual({ failedIds: ['a', 'b'], retry: true })
    expect(showError).toHaveBeenCalled()
  })

  it('reports only the errored members, by name', async () => {
    batchAddMembersToTeam.mockResolvedValue({
      success: true,
      data: { added: ['b'], skipped: [], errors: [{ agentId: 'a', error: '停用' }], addedCount: 1 }
    })

    expect(await submit()).toEqual({ failedIds: ['a'], retry: false })
    expect(showError).toHaveBeenCalledWith('部分成員加入失敗', '小明: 停用')
  })
})
