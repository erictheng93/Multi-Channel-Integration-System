import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

const mockCreateRule = vi.fn()
const mockUpdateRule = vi.fn()
const mockDeleteRule = vi.fn()
vi.mock('@/api/autoReply', () => ({
  createRule: (...args: unknown[]) => mockCreateRule(...args),
  updateRule: (...args: unknown[]) => mockUpdateRule(...args),
  deleteRule: (...args: unknown[]) => mockDeleteRule(...args),
}))

const mockFetchRules = vi.fn()
const mockUpsertRule = vi.fn()
const mockToggleRuleActive = vi.fn()
const mockRules: unknown[] = []
const mockRulesPagination = { page: 1, limit: 20, total: 0 }
const mockTogglingRuleIds = new Set<number>()
vi.mock('@/stores/autoReply', () => ({
  useAutoReplyStore: () => ({
    fetchRules: mockFetchRules,
    upsertRule: mockUpsertRule,
    toggleRuleActive: mockToggleRuleActive,
    rules: mockRules,
    rulesPagination: mockRulesPagination,
    togglingRuleIds: mockTogglingRuleIds,
  }),
}))

import { useRuleEditor } from './useRuleEditor'

const mockRule = {
  id: 1,
  teamId: 1,
  name: 'Test Rule',
  triggerType: 'keyword' as const,
  priority: 100,
  isActive: true,
  allowPushFallback: false,
  createdBy: null,
  createdAt: null,
  updatedAt: null,
  deletedAt: null,
  conditions: [
    {
      id: 1,
      conditionType: 'contains' as const,
      value: 'hello',
      caseSensitive: false,
      matchMode: 'any' as const,
    },
  ],
  actions: [
    {
      id: 1,
      actionType: 'reply_text' as const,
      content: '{"text":"Hi"}',
      sortOrder: 0,
    },
  ],
}

describe('useRuleEditor', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    mockCreateRule.mockResolvedValue({ data: { ...mockRule, id: 99 } })
    mockUpdateRule.mockResolvedValue({ data: { ...mockRule, name: 'Updated Rule' } })
    mockDeleteRule.mockResolvedValue({})
    mockFetchRules.mockResolvedValue(undefined)
    mockToggleRuleActive.mockResolvedValue(true)
    mockRules.length = 0
  })

  it('has correct initial state', () => {
    const { expandedRuleId, isCreating, saving, formData } = useRuleEditor()

    expect(expandedRuleId.value).toBeNull()
    expect(isCreating.value).toBe(false)
    expect(saving.value).toBe(false)
    expect(formData.name).toBe('')
    expect(formData.triggerType).toBe('keyword')
    expect(formData.priority).toBe(100)
    expect(formData.isActive).toBe(true)
    expect(formData.conditions).toEqual([])
    expect(formData.actions).toEqual([])
  })

  it('startCreate sets isCreating true and resets form', () => {
    const { isCreating, expandedRuleId, formData, startCreate, expandRule } =
      useRuleEditor()

    // First expand a rule to populate state
    expandRule(mockRule)
    expect(expandedRuleId.value).toBe(1)

    startCreate()

    expect(isCreating.value).toBe(true)
    expect(expandedRuleId.value).toBeNull()
    expect(formData.name).toBe('')
    expect(formData.conditions).toEqual([])
    expect(formData.actions).toEqual([])
  })

  it('expandRule sets expandedRuleId and populates form from rule', () => {
    const { expandedRuleId, isCreating, formData, expandRule } =
      useRuleEditor()

    expandRule(mockRule)

    expect(expandedRuleId.value).toBe(1)
    expect(isCreating.value).toBe(false)
    expect(formData.name).toBe('Test Rule')
    expect(formData.triggerType).toBe('keyword')
    expect(formData.priority).toBe(100)
    expect(formData.isActive).toBe(true)
    expect(formData.conditions).toHaveLength(1)
    expect(formData.conditions[0]!.conditionType).toBe('contains')
    expect(formData.conditions[0]!.value).toBe('hello')
    expect(formData.actions).toHaveLength(1)
    expect(formData.actions[0]!.actionType).toBe('reply_text')
    expect(formData.actions[0]!.content).toBe('{"text":"Hi"}')
  })

  it('expandRule on same rule collapses (toggles)', () => {
    const { expandedRuleId, formData, expandRule } = useRuleEditor()

    expandRule(mockRule)
    expect(expandedRuleId.value).toBe(1)

    expandRule(mockRule)
    expect(expandedRuleId.value).toBeNull()
    expect(formData.name).toBe('')
  })

  it('collapseRule resets all state', () => {
    const { expandedRuleId, isCreating, formData, expandRule, collapseRule } =
      useRuleEditor()

    expandRule(mockRule)
    collapseRule()

    expect(expandedRuleId.value).toBeNull()
    expect(isCreating.value).toBe(false)
    expect(formData.name).toBe('')
    expect(formData.conditions).toEqual([])
    expect(formData.actions).toEqual([])
  })

  it('addCondition pushes to conditions with trimmed value', () => {
    const { formData, addCondition } = useRuleEditor()

    addCondition('contains', '  hello world  ')

    expect(formData.conditions).toHaveLength(1)
    expect(formData.conditions[0]).toEqual({
      conditionType: 'contains',
      value: 'hello world',
      caseSensitive: false,
      matchMode: 'any',
    })
  })

  it('addCondition with empty value does nothing', () => {
    const { formData, addCondition } = useRuleEditor()

    addCondition('contains', '')
    addCondition('contains', '   ')

    expect(formData.conditions).toHaveLength(0)
  })

  it('removeCondition splices at given index', () => {
    const { formData, addCondition, removeCondition } = useRuleEditor()

    addCondition('contains', 'first')
    addCondition('exact', 'second')
    addCondition('regex', 'third')

    removeCondition(1)

    expect(formData.conditions).toHaveLength(2)
    expect(formData.conditions[0]!.value).toBe('first')
    expect(formData.conditions[1]!.value).toBe('third')
  })

  it('addAction pushes with default content from map', () => {
    const { formData, addAction } = useRuleEditor()

    addAction('reply_text')
    addAction('reply_image')

    expect(formData.actions).toHaveLength(2)
    expect(formData.actions[0]!.actionType).toBe('reply_text')
    expect(formData.actions[0]!.content).toBe(JSON.stringify({ text: '' }))
    expect(formData.actions[0]!.sortOrder).toBe(0)
    expect(formData.actions[1]!.actionType).toBe('reply_image')
    expect(formData.actions[1]!.content).toBe(
      JSON.stringify({ url: '', previewUrl: '' }),
    )
    expect(formData.actions[1]!.sortOrder).toBe(1)
  })

  it('removeAction splices and re-indexes sortOrder', () => {
    const { formData, addAction, removeAction } = useRuleEditor()

    addAction('reply_text')
    addAction('reply_image')
    addAction('reply_flex')

    removeAction(0)

    expect(formData.actions).toHaveLength(2)
    expect(formData.actions[0]!.actionType).toBe('reply_image')
    expect(formData.actions[0]!.sortOrder).toBe(0)
    expect(formData.actions[1]!.actionType).toBe('reply_flex')
    expect(formData.actions[1]!.sortOrder).toBe(1)
  })

  it('saveRule in create mode calls createRule, upserts result, collapses, returns true', async () => {
    const { formData, startCreate, saveRule, isCreating, expandedRuleId } =
      useRuleEditor()

    startCreate()
    formData.name = 'New Rule'
    formData.triggerType = 'keyword'

    const result = await saveRule()

    expect(result).toBe(true)
    expect(mockCreateRule).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'New Rule', triggerType: 'keyword' }),
      { scope: 'global' }
    )
    // Optimistic: upsertRule called twice (once for preview, once swapped with server data)
    expect(mockUpsertRule).toHaveBeenCalled()
    expect(mockFetchRules).not.toHaveBeenCalled()
    expect(isCreating.value).toBe(false)
    expect(expandedRuleId.value).toBeNull()
  })

  it('saveRule in update mode calls updateRule with expandedRuleId, returns true', async () => {
    const { expandRule, saveRule, formData } = useRuleEditor()

    expandRule(mockRule)
    formData.name = 'Updated Rule'

    const result = await saveRule()

    expect(result).toBe(true)
    expect(mockUpdateRule).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ name: 'Updated Rule' }),
    )
    // Optimistic: uses upsertRule instead of fetchRules
    expect(mockUpsertRule).toHaveBeenCalled()
    expect(mockFetchRules).not.toHaveBeenCalled()
  })

  it('saveRule with empty name returns false without API call', async () => {
    const { startCreate, formData, saveRule } = useRuleEditor()

    startCreate()
    formData.name = '   '

    const result = await saveRule()

    expect(result).toBe(false)
    expect(mockCreateRule).not.toHaveBeenCalled()
    expect(mockUpdateRule).not.toHaveBeenCalled()
  })

  it('removeRule calls deleteRule without refetching, returns true', async () => {
    const { removeRule } = useRuleEditor()

    const result = await removeRule(42)

    expect(result).toBe(true)
    expect(mockDeleteRule).toHaveBeenCalledWith(42)
    expect(mockFetchRules).not.toHaveBeenCalled()
  })

  it('toggleRuleActive delegates to store.toggleRuleActive with rule id', async () => {
    const { toggleRuleActive } = useRuleEditor()

    const result = await toggleRuleActive(mockRule)

    expect(result).toBe(true)
    expect(mockToggleRuleActive).toHaveBeenCalledWith(1)
  })
})

describe('useRuleEditor optimistic writes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRules.length = 0
    mockRules.push({ ...mockRule }, { ...mockRule, id: 2 })
    mockRulesPagination.total = 2
    mockToggleRuleActive.mockResolvedValue(true)
    mockUpsertRule.mockImplementation((rule: { id: number }) => {
      const i = (mockRules as { id: number }[]).findIndex(r => r.id === rule.id)
      if (i === -1) { mockRules.unshift(rule) } else { mockRules.splice(i, 1, rule) }
    })
  })

  const ids = () => (mockRules as { id: number }[]).map(r => r.id)

  it.each([
    ['a thrown error', () => Promise.reject(new Error('500'))],
    ['success: false', () => Promise.resolve({ success: false })],
  ])('removeRule drops the row at once and restores it in place after %s', async (_, fail) => {
    mockDeleteRule.mockImplementationOnce(fail)
    const pending = useRuleEditor().removeRule(1)
    expect(ids()).toEqual([2])
    expect(mockRulesPagination.total).toBe(1)
    expect(await pending).toBe(false)
    expect(ids()).toEqual([1, 2])
    expect(mockRulesPagination.total).toBe(2)
  })

  it('a failed save does not take over an editor opened since', async () => {
    let reject!: (_e: Error) => void
    mockUpdateRule.mockReturnValueOnce(new Promise((_, r) => { reject = r }))
    const editor = useRuleEditor()
    editor.expandRule(mockRule)
    const pending = editor.saveRule()
    editor.startCreate()
    editor.formData.name = 'new one'
    reject(new Error('500'))
    expect(await pending).toBe(false)
    expect(editor.isCreating.value).toBe(true)
    expect(editor.formData.name).toBe('new one')
  })

  it('saving the same rule twice sends one request', async () => {
    let resolve!: (_v: unknown) => void
    mockUpdateRule.mockReturnValueOnce(new Promise(r => { resolve = r }))
    const editor = useRuleEditor()
    editor.expandRule(mockRule)
    const first = editor.saveRule()
    expect(await editor.saveRule()).toBeNull()
    editor.expandRule(mockRule)
    expect(editor.saving.value).toBe(true)
    expect(await editor.saveRule()).toBeNull()
    resolve({ data: mockRule })
    await first
    expect(mockUpdateRule).toHaveBeenCalledOnce()
    expect(editor.saving.value).toBe(false)
  })

  it('toggle keeps the open editor in step, reverts it on failure, and ignores a double click', async () => {
    let resolve!: (_v: boolean) => void
    mockToggleRuleActive.mockReturnValueOnce(new Promise<boolean>(r => { resolve = r }))
    const editor = useRuleEditor()
    editor.expandRule(mockRule)
    const pending = editor.toggleRuleActive(mockRule)
    expect(editor.formData.isActive).toBe(false)
    mockTogglingRuleIds.add(1)
    expect(await editor.toggleRuleActive(mockRule)).toBeNull()
    mockTogglingRuleIds.clear()
    resolve(false)
    expect(await pending).toBe(false)
    expect(editor.formData.isActive).toBe(true)
  })
})
