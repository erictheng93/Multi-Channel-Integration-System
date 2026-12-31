import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'

const { api, showSuccess, showError } = vi.hoisted(() => ({
  api: {
    getTeamMembersWithTeams: vi.fn(),
    removeMemberFromTeam: vi.fn(),
    bulkRemoveMembersFromTeam: vi.fn()
  },
  showSuccess: vi.fn(),
  showError: vi.fn()
}))

vi.mock('@/api/team', () => ({ teamApi: api }))
vi.mock('@/stores/qrcode', () => ({ useQRCodeStore: () => ({ loadQRCode: vi.fn() }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ currentAgent: null }) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ showSuccess, showError }) }))
vi.mock('@/composables/useConfirmDialog', () => ({
  useConfirmDialog: () => ({
    showConfirm: vi.fn().mockResolvedValue(true),
    showDanger: vi.fn().mockResolvedValue(true)
  })
}))

import TeamCard from './TeamCard.vue'
import { useTeamStore } from '@/stores/team'

const team = { id: 1, name: '一組', isActive: true, memberCount: 3, createdAt: '', updatedAt: '' }
const rows = ['甲', '乙', '丙'].map(name => ({
  id: name, email: `${name}@x`, displayName: name, role: 'agent', isActive: true, teams: []
}))

function deferred() {
  let resolve!: (_v: unknown) => void
  let reject!: (_e: Error) => void
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function open() {
  const wrapper = mount(TeamCard, {
    props: { team },
    global: {
      stubs: {
        TeamDetailModal: defineComponent({ template: '<div><slot name="members" /></div>' }),
        TeamQRSection: true,
        SelectMemberToTeamModal: true,
        Dropdown: true,
        HamsterLoader: { template: '<div class="loader" />' }
      }
    }
  })
  await wrapper.find('article').trigger('click')
  await flushPromises()
  return wrapper
}

const names = (w: Awaited<ReturnType<typeof open>>) => w.findAll('.member-name').map(n => n.text())
const adding = (w: Awaited<ReturnType<typeof open>>, ...args: unknown[]) =>
  w.findComponent({ name: 'SelectMemberToTeamModal' }).vm.$emit('adding', ...args)

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  useTeamStore().teams = [{ ...team }]
  api.getTeamMembersWithTeams.mockResolvedValue({ success: true, data: rows })
})

describe('TeamCard member changes', () => {
  it.each(['rejected', 'thrown'])('hides a removed member at once and restores its position when %s', async (kind) => {
    const request = deferred()
    api.removeMemberFromTeam.mockReturnValue(request.promise)
    const wrapper = await open()

    await wrapper.findAll('.btn-remove')[1]!.trigger('click')
    await flushPromises()
    expect(names(wrapper)).toEqual(['甲', '丙'])
    expect(useTeamStore().teams[0]?.memberCount).toBe(2)

    if (kind === 'thrown') {request.reject(new Error('x'))} else {request.resolve({ success: false })}
    await flushPromises()
    expect(names(wrapper)).toEqual(['甲', '乙', '丙'])
    expect(useTeamStore().teams[0]?.memberCount).toBe(3)
    expect(showError).toHaveBeenCalled()
  })

  it('restores only the failed ids of a bulk remove and names them', async () => {
    const request = deferred()
    api.bulkRemoveMembersFromTeam.mockReturnValue(request.promise)
    const wrapper = await open()

    const button = (text: string) => wrapper.findAll('button').find(b => b.text().includes(text))!
    await button('批量選擇').trigger('click')
    await button('全選').trigger('click')
    await button('移除選取').trigger('click')
    await flushPromises()
    expect(names(wrapper)).toEqual([])

    request.resolve({ success: true, data: { removedCount: 2, failed: [{ agentId: '乙', error: 'x' }] } })
    await flushPromises()
    expect(names(wrapper)).toEqual(['乙'])
    expect(showError).toHaveBeenCalledWith('部分成員移除失敗: 乙')
    expect(wrapper.emitted('member-updated')).toHaveLength(1)
  })

  it('shows added members before the server answers and drops only the failed ones', async () => {
    const request = deferred()
    const wrapper = await open()
    const picked = ['丁', '戊'].map(id => ({ id, email: id, displayName: id, role: 'agent', isActive: true }))

    adding(wrapper, picked, 'member', request.promise)
    await flushPromises()
    expect(names(wrapper)).toEqual(['甲', '乙', '丙', '丁', '戊'])
    expect(useTeamStore().teams[0]?.memberCount).toBe(5)

    // A refetch that lands mid-request keeps them, without a loader
    await wrapper.find('article').trigger('click')
    expect(wrapper.find('.loader').exists()).toBe(false)
    await flushPromises()
    expect(names(wrapper)).toHaveLength(5)

    request.resolve({ failedIds: ['戊'], retry: false })
    await flushPromises()
    expect(names(wrapper)).toEqual(['甲', '乙', '丙', '丁'])
    expect(useTeamStore().teams[0]?.memberCount).toBe(4)
  })
})
