import { describe, expect, it, vi } from 'vitest'
import type { Team } from '@/types'

const { deleteTeam, showSuccess, showError, teams } = vi.hoisted(() => ({
  deleteTeam: vi.fn(),
  showSuccess: vi.fn(),
  showError: vi.fn(),
  teams: [{ id: 3, name: '客服一組' }]
}))

vi.mock('@/api/team', () => ({ teamApi: { deleteTeam } }))
vi.mock('@/stores/team', () => ({ useTeamStore: () => ({ teams, members: [] }) }))
vi.mock('@/stores/qrcode', () => ({ useQRCodeStore: () => ({}) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showSuccess, showError }) }))
vi.mock('@/composables/useConfirmDialog', () => ({
  useConfirmDialog: () => ({ showDanger: vi.fn().mockResolvedValue(true) })
}))

import { useTeamOperations } from './useTeamOperations'

describe('removeTeam', () => {
  it('keeps the team and reports the error when the server rejects the delete', async () => {
    deleteTeam.mockResolvedValue({ success: false, error: '權限不足' })

    await useTeamOperations().removeTeam(teams[0] as Team)

    expect(teams).toHaveLength(1)
    expect(showSuccess).not.toHaveBeenCalled()
    expect(showError).toHaveBeenCalledWith('移除團隊失敗', '權限不足')
  })
})
