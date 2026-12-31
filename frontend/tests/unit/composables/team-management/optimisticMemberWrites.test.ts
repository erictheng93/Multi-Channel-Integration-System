import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { useTeamStore } from '@/stores/team'
import { useMemberEditForm } from '@/composables/team-management/useMemberEditForm'
import { useBulkMemberEdit } from '@/composables/team-management/useBulkMemberEdit'
import { useMemberOperations } from '@/composables/team-management/useMemberOperations'
import type { TeamMember } from '@/types'

const { api, toast } = vi.hoisted(() => ({
  api: {
    getMembers: vi.fn(),
    addMember: vi.fn(),
    removeMember: vi.fn(),
    bulkDeleteMembers: vi.fn(),
    updateMember: vi.fn(),
    joinTeam: vi.fn(),
    joinMultipleTeams: vi.fn(),
    leaveTeam: vi.fn(),
    batchEditMembers: vi.fn(),
    resetPasswordWithPolicy: vi.fn()
  },
  toast: { showSuccess: vi.fn(), showError: vi.fn() }
}))

vi.mock('@/api/team', () => ({ teamApi: api }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/composables/useConfirmDialog', () => ({
  useConfirmDialog: () => ({ showDanger: async () => true, showWarning: async () => true })
}))
vi.mock('@/services/websocketManager', () => ({
  getWebSocketManager: () => ({ setEventCallbacks: vi.fn() })
}))

const membership = (teamId: number) =>
  ({ teamId, teamName: `T${teamId}`, roleInTeam: 'member' as const, isPrimary: teamId === 1 })

const member = (id: string, teamIds: number[] = []): TeamMember => ({
  id, loginId: id, name: id, email: `${id}@x.io`, role: 'agent', status: 'active',
  createdAt: '2024-01-01', updatedAt: '2024-01-01', teams: teamIds.map(membership)
})

function seed() {
  const store = useTeamStore()
  store.members = [member('a', [1]), member('b', [1]), member('c')]
  store.teams = [1, 2, 3].map(id => ({
    id, name: `T${id}`, isActive: true, createdAt: '', updatedAt: '', memberCount: id === 1 ? 2 : 0
  }))
  return store
}

const ids = (store: ReturnType<typeof useTeamStore>) => store.members.map(m => m.id)
const counts = (store: ReturnType<typeof useTeamStore>) => store.teams.map(t => t.memberCount)
const teamsOf = (store: ReturnType<typeof useTeamStore>, id: string) =>
  store.members.find(m => m.id === id)?.teams?.map(t => t.teamId)

describe('optimistic member writes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    setActivePinia(createPinia())
    api.getMembers.mockResolvedValue({ success: false })
  })

  it('removeMember puts back only that member, keeping newer changes', async () => {
    const store = seed()
    let reject!: (_e: Error) => void
    api.removeMember.mockReturnValue(new Promise((_, r) => { reject = r }))

    const pending = store.removeMember('a')
    expect(ids(store)).toEqual(['b', 'c'])
    expect(counts(store)).toEqual([1, 0, 0])
    store.members = [...store.members, member('d')]
    reject(new Error('boom'))

    await expect(pending).rejects.toThrow('boom')
    expect(ids(store)).toEqual(['a', 'b', 'c', 'd'])
    expect(counts(store)).toEqual([2, 0, 0])
  })

  it('bulk delete restores the accounts the server did not delete and says which', async () => {
    const store = seed()
    store.selectedMemberIds = new Set(['a', 'b'])
    api.bulkDeleteMembers.mockResolvedValue({
      success: true,
      data: { deleted: ['a'], failed: [{ memberId: 'b', error: '無權限' }], deletedCount: 1 }
    })

    await useMemberOperations().bulkDeleteMembers('me')

    expect(ids(store)).toEqual(['b', 'c'])
    expect(counts(store)).toEqual([1, 0, 0])
    expect(toast.showSuccess).toHaveBeenCalledWith('成功刪除成員', '已刪除 1 位成員')
    expect(toast.showError).toHaveBeenCalledWith('1 位成員未刪除', 'b: 無權限')
  })

  it('counts the new member in the chosen team, only after the server accepts', async () => {
    const store = seed()
    api.addMember.mockResolvedValue({ success: true, data: member('n') })
    const operations = useMemberOperations()
    operations.addMemberForm.group = '2'

    await operations.submitAddMember()

    expect(counts(store)).toEqual([2, 1, 0])
  })

  async function editMember(store: ReturnType<typeof useTeamStore>) {
    const current = ref<TeamMember | null>(store.members[0] ?? null)
    const form = useMemberEditForm(current)
    form.initTeams([membership(1)])
    form.formData.value.displayName = 'New'
    form.removeTeamFromPending(1)
    form.addTeamToPending(2, 'T2')
    form.addTeamToPending(3, 'T3')
    await form.saveChanges()
    return { form, current }
  }

  it('edit: applies at once, reports success only after the server, undoes only what failed', async () => {
    const store = seed()
    api.updateMember.mockResolvedValue({ success: true })
    let answer!: () => void
    const gate = new Promise<void>(resolve => { answer = resolve })
    api.leaveTeam.mockImplementation(async () => { await gate; throw new Error('斷線') })
    api.joinMultipleTeams.mockImplementation(async () => {
      await gate
      return { success: true, data: { added: [2], skipped: [], errors: [{ teamId: 3, error: '已停用' }] } }
    })

    await editMember(store)

    expect(store.members[0]?.name).toBe('New')
    expect(teamsOf(store, 'a')).toEqual([2, 3])
    expect(counts(store)).toEqual([1, 1, 1])
    expect(toast.showSuccess).not.toHaveBeenCalled()
    answer()
    await flushPromises()

    expect(store.members[0]?.name).toBe('New')
    expect(teamsOf(store, 'a')).toEqual([1, 2])
    expect(counts(store)).toEqual([2, 1, 0])
    expect(toast.showSuccess).not.toHaveBeenCalled()
    const [title, message] = toast.showError.mock.calls[0] ?? []
    expect(title).toBe('部分儲存失敗')
    expect(message).toContain('離開團隊「T1」失敗: 斷線')
    expect(message).toContain('加入團隊「T3」失敗: 已停用')
    expect(message).toContain('其他變更已儲存')
    expect(api.getMembers).toHaveBeenCalled()
  })

  it('edit: a late failure leaves another member\'s form and a newer value alone', async () => {
    const store = seed()
    api.updateMember.mockResolvedValue({ success: false, error: 'no' })
    api.leaveTeam.mockResolvedValue({ success: true })
    api.joinMultipleTeams.mockResolvedValue({ success: true, data: { added: [2, 3], skipped: [], errors: [] } })

    const { form, current } = await editMember(store)
    current.value = store.members[2] ?? null
    await flushPromises()
    expect(form.formData.value.displayName).toBe('c')
    expect(form.isDirty.value).toBe(false)
    expect(store.members[0]?.name).toBe('a')

    api.updateMember.mockImplementation(async () => {
      store.updateMemberLocal('a', { name: 'From elsewhere' })
      return { success: false, error: 'no' }
    })
    await editMember(store)
    await flushPromises()
    expect(store.members[0]?.name).toBe('From elsewhere')
  })

  it('edit: a failed profile save does not wipe teams that never loaded', async () => {
    const store = seed()
    api.updateMember.mockResolvedValue({ success: false, error: 'no' })
    const form = useMemberEditForm(ref(store.members[0] ?? null))
    form.formData.value.displayName = 'New'

    await form.saveChanges()
    await flushPromises()

    expect(teamsOf(store, 'a')).toEqual([1])
    expect(store.members[0]?.name).toBe('a')
    expect(form.formData.value.displayName).toBe('New')
    expect(form.isDirty.value).toBe(true)
  })

  function bulkEdit(store: ReturnType<typeof useTeamStore>) {
    const bulk = useBulkMemberEdit()
    bulk.initializeMembers(store.members.slice(0, 2))
    bulk.updateMemberForm('a', 'displayName', 'A2')
    bulk.updateMemberForm('b', 'displayName', 'B2')
    bulk.initMemberTeams('a', [membership(1)])
    bulk.addTeamToMember('a', 2, 'T2')
    return bulk
  }

  it('bulk edit: applies before the answer and restores only the failed member', async () => {
    const store = seed()
    api.batchEditMembers.mockResolvedValue({
      success: true,
      data: {
        successCount: 1,
        results: [
          { memberId: 'a', success: true, profileUpdated: true, teamsAdded: [2], teamsRemoved: [] },
          { memberId: 'b', success: false, error: 'no', profileUpdated: false, teamsAdded: [], teamsRemoved: [] }
        ]
      }
    })

    const pending = bulkEdit(store).saveAllChanges('me')
    expect(store.members.map(m => m.name)).toEqual(['A2', 'B2', 'c'])
    expect(counts(store)).toEqual([2, 1, 0])
    await pending

    expect(store.members.map(m => m.name)).toEqual(['A2', 'b', 'c'])
    expect(teamsOf(store, 'a')).toEqual([1, 2])
  })

  it.each([
    ['rejects', () => api.batchEditMembers.mockRejectedValue(new Error('斷線'))],
    ['answers success:false', () => api.batchEditMembers.mockResolvedValue({ success: false, error: '斷線' })]
  ])('bulk edit: restores everything and keeps the typed edits when the request %s', async (_name, arrange) => {
    const store = seed()
    arrange()
    const bulk = bulkEdit(store)

    await bulk.saveAllChanges('me')

    expect(store.members.map(m => m.name)).toEqual(['a', 'b', 'c'])
    expect(teamsOf(store, 'a')).toEqual([1])
    expect(counts(store)).toEqual([2, 0, 0])
    bulk.initMemberTeams('a', [membership(1)])
    expect(bulk.memberStates.value.get('a')?.formData.displayName).toBe('A2')
    expect(bulk.memberStates.value.get('a')?.pendingTeamChanges).toHaveLength(1)
  })

  it('password reset leaves the lists rendered', async () => {
    const store = seed()
    api.resetPasswordWithPolicy.mockReturnValue(new Promise(() => {}))

    void store.resetPasswordWithPolicy('a', { newPassword: 'x'.repeat(8), policy: 'changeable' })

    expect(store.loading).toBe(false)
  })
})
