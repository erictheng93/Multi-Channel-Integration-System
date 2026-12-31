import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Team } from '@/types'

const { api, showSuccess, showError, loadQRCode, store } = vi.hoisted(() => ({
  api: { createTeam: vi.fn(), batchAddMembersToTeam: vi.fn(), deleteTeam: vi.fn() },
  showSuccess: vi.fn(),
  showError: vi.fn(),
  loadQRCode: vi.fn(),
  store: {
    teams: [] as Array<{ id: number; name: string; memberCount?: number }>,
    members: [] as Array<{ id: string; name: string; teams?: Array<{ teamId: number }> }>,
    loadMembers: vi.fn()
  }
}))

vi.mock('@/api/team', () => ({ teamApi: api }))
vi.mock('@/stores/team', () => ({ useTeamStore: () => store }))
vi.mock('@/stores/qrcode', () => ({ useQRCodeStore: () => ({ loadQRCode }) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showSuccess, showError }) }))
vi.mock('@/composables/useConfirmDialog', () => ({
  useConfirmDialog: () => ({ showDanger: vi.fn().mockResolvedValue(true) })
}))

import { deletingTeamIds, useTeamOperations } from './useTeamOperations'

function openForm() {
  const ops = useTeamOperations()
  ops.openAddTeamModal()
  Object.assign(ops.addTeamForm, { name: '新團隊', selectedMembers: ['a', 'b'] })
  return ops
}

const created = { success: true, data: { id: 9, name: '新團隊', qrCode: 'q' } }

beforeEach(() => {
  vi.clearAllMocks()
  store.teams = []
  store.members = [{ id: 'a', name: '小明' }, { id: 'b', name: '小華' }]
})

describe('submitAddTeam', () => {
  it('stays busy until the team exists, and does not wait for the QR code', async () => {
    let finish!: (_v: unknown) => void
    api.createTeam.mockReturnValue(new Promise(resolve => { finish = resolve }))
    api.batchAddMembersToTeam.mockReturnValue(new Promise(() => {}))
    loadQRCode.mockReturnValue(new Promise(() => {}))
    const ops = openForm()

    void ops.submitAddTeam()
    void ops.submitAddTeam()
    ops.closeAddTeamModal()
    expect(api.createTeam).toHaveBeenCalledTimes(1)
    expect(ops.addTeamModal.value).toBe(true)
    expect(ops.addTeamLoading.value).toBe(true)
    expect(showSuccess).not.toHaveBeenCalled()

    finish(created)
    await vi.waitFor(() => expect(store.teams).toHaveLength(1))
    expect(ops.addTeamModal.value).toBe(false)
    expect(store.members[0]?.teams).toHaveLength(1)
  })

  it.each(['rejected', 'thrown'])('keeps the typed input when creation is %s', async (kind) => {
    if (kind === 'thrown') {api.createTeam.mockRejectedValue(new Error('x'))}
    else {api.createTeam.mockResolvedValue({ success: false })}
    const ops = openForm()

    await ops.submitAddTeam()

    expect(ops.addTeamModal.value).toBe(true)
    expect(ops.addTeamForm.name).toBe('新團隊')
    expect(showError).toHaveBeenCalled()
  })

  it('says so when every member fails to join', async () => {
    api.createTeam.mockResolvedValue(created)
    api.batchAddMembersToTeam.mockResolvedValue({ success: false })

    await openForm().submitAddTeam()

    expect(store.teams[0]?.memberCount).toBe(0)
    expect(store.members[0]?.teams).toEqual([])
    expect(showError).toHaveBeenCalledWith('成員加入失敗', expect.stringContaining('小明、小華'))
  })

  it('takes out only the members that failed', async () => {
    api.createTeam.mockResolvedValue(created)
    api.batchAddMembersToTeam.mockResolvedValue({
      success: true,
      data: { added: ['a'], skipped: [], errors: [{ agentId: 'b', error: 'x' }] }
    })

    await openForm().submitAddTeam()

    expect(store.teams[0]?.memberCount).toBe(1)
    expect(store.members[0]?.teams).toHaveLength(1)
    expect(store.members[1]?.teams).toEqual([])
    expect(showError).toHaveBeenCalledWith('部分成員添加失敗', expect.stringContaining('小華'))
  })
})

describe('removeTeam', () => {
  it('marks the team busy until the server answers, then refreshes members silently', async () => {
    let finish!: (_v: unknown) => void
    api.deleteTeam.mockReturnValue(new Promise(resolve => { finish = resolve }))
    store.teams = [{ id: 3, name: '一組' }]
    const ops = useTeamOperations()

    const done = ops.removeTeam(store.teams[0] as Team)
    await vi.waitFor(() => expect(deletingTeamIds.has(3)).toBe(true))
    expect(store.teams).toHaveLength(1)
    finish({ success: true })
    await done

    expect(deletingTeamIds.has(3)).toBe(false)
    expect(store.teams).toHaveLength(0)
    expect(store.loadMembers).toHaveBeenCalledWith({ silent: true })
  })
})
