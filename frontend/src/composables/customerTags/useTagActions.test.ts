import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, reactive, ref } from 'vue'
import type { Tag } from '@/types/tag'

const mockCreate = vi.fn()
const mockUpdate = vi.fn()
const mockDelete = vi.fn()
vi.mock('@/api/tags', () => ({
  createTag: (...a: unknown[]) => mockCreate(...a),
  updateTag: (...a: unknown[]) => mockUpdate(...a),
  deleteTag: (...a: unknown[]) => mockDelete(...a),
}))
vi.mock('@/services/tagCacheService', () => ({
  tagCacheService: { optimisticAddTag: vi.fn(), optimisticUpdateTag: vi.fn(), optimisticRemoveTag: vi.fn() },
}))

import { useTagActions } from './useTagActions'

const tag = (id: number, name: string): Tag => ({
  id, name, color: '#000000', description: null, isActive: true, createdBy: 'a', createdAt: '', updatedAt: ''
})

function setup() {
  const store = reactive({ tags: [tag(1, 'a'), tag(2, 'b'), tag(3, 'c'), tag(4, 'd')] })
  const formData = ref({ name: 'new', color: '#111111', description: '' })
  const editing = ref<Tag | null>(null)
  const deleting = ref<Tag | null>(null)
  const success = vi.fn()
  const error = vi.fn()
  const reopen = vi.fn()
  const actions = useTagActions(store, computed(() => store.tags), formData, editing, deleting,
    success, error, () => { editing.value = null }, () => { deleting.value = null }, reopen)
  const names = () => store.tags.map(t => t.name)
  return { store, editing, deleting, success, error, reopen, actions, names }
}

const failures = [
  ['a thrown error', () => Promise.reject(new Error('500'))],
  ['success: false', () => Promise.resolve({ success: false })],
] as const

describe('useTagActions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it.each(failures)('create: shows at once, toasts after, and gives input back on %s', async (_, fail) => {
    mockCreate.mockImplementation(fail)
    const s = setup()
    const pending = s.actions.saveTag()
    expect(s.names()[0]).toBe('new')
    expect(s.success).not.toHaveBeenCalled()
    await pending
    expect(s.names()).toEqual(['a', 'b', 'c', 'd'])
    expect(s.reopen).toHaveBeenCalledWith(null, { name: 'new', color: '#111111', description: '' })
    expect(s.success).not.toHaveBeenCalled()
  })

  it('create: swaps in the server tag and then toasts', async () => {
    mockCreate.mockResolvedValue({ success: true, data: tag(9, 'new') })
    const s = setup()
    await s.actions.saveTag()
    expect(s.store.tags[0]!.id).toBe(9)
    expect(s.success).toHaveBeenCalledOnce()
  })

  it.each(failures)('update: rolls back only its own values on %s', async (_, fail) => {
    mockUpdate.mockImplementation(fail)
    const s = setup()
    s.editing.value = s.store.tags[0]!
    const pending = s.actions.saveTag()
    expect(s.names()[0]).toBe('new')
    s.store.tags[0] = { ...s.store.tags[0]!, color: '#222222' }
    await pending
    expect(s.store.tags[0]).toMatchObject({ name: 'a', color: '#222222' })
    expect(s.success).not.toHaveBeenCalled()
    expect(s.reopen).toHaveBeenCalledOnce()
  })

  it.each(failures)('delete: restores at the old position on %s', async (_, fail) => {
    mockDelete.mockImplementation(fail)
    const s = setup()
    s.deleting.value = s.store.tags[1]!
    const pending = s.actions.executeDelete()
    expect(s.names()).toEqual(['a', 'c', 'd'])
    expect(s.success).not.toHaveBeenCalled()
    await pending
    expect(s.names()).toEqual(['a', 'b', 'c', 'd'])
    expect(s.error).toHaveBeenCalledOnce()
  })

  it('bulk delete: restores only the failed tags, names them and counts the rest', async () => {
    mockDelete.mockImplementation((id: number) =>
      id === 3 ? Promise.reject(new Error('500')) : Promise.resolve({ success: true }))
    const s = setup()
    const pending = s.actions.executeBulkDelete([3, 1], vi.fn(), vi.fn())
    expect(s.names()).toEqual(['b', 'd'])
    await pending
    expect(s.names()).toEqual(['b', 'c', 'd'])
    expect(s.error).toHaveBeenCalledWith('批量刪除部分失敗', '已刪除 1 個標籤，「c」刪除失敗，請重試')
    expect(s.success).not.toHaveBeenCalled()
  })
})
