import { ref, reactive, computed } from 'vue'
import type { AutoReplyRule, CreateRuleRequest, UpdateRuleRequest } from '@/api/autoReply'
import { createRule, updateRule, deleteRule } from '@/api/autoReply'
import { useAutoReplyStore } from '@/stores/autoReply'

interface RuleFormData {
  name: string
  triggerType: 'welcome' | 'keyword' | 'off_hours' | 'fallback'
  priority: number
  isActive: boolean
  allowPushFallback: boolean
  conditions: Array<{
    conditionType: 'exact' | 'contains' | 'regex' | 'message_type'
    value: string
    caseSensitive: boolean
    matchMode: 'any' | 'all'
  }>
  actions: Array<{
    actionType: 'reply_text' | 'reply_image' | 'reply_flex'
    content: string
    sortOrder: number
  }>
}

export function useRuleEditor() {
  const store = useAutoReplyStore()
  const expandedRuleId = ref<number | null>(null)
  const isCreating = ref(false)
  const pendingSaves = reactive(new Set<number>())
  const saving = computed(() => expandedRuleId.value !== null && pendingSaves.has(expandedRuleId.value))
  const formData = reactive<RuleFormData>(getEmptyForm())

  function getEmptyForm(): RuleFormData {
    return {
      name: '',
      triggerType: 'keyword',
      priority: 100,
      isActive: true,
      allowPushFallback: false,
      conditions: [],
      actions: []
    }
  }

  function resetForm() {
    Object.assign(formData, getEmptyForm())
  }

  function expandRule(rule: AutoReplyRule) {
    // Still being created: there is no server id to edit yet
    if (rule.id < 0) {return}
    if (expandedRuleId.value === rule.id) {
      collapseRule()
      return
    }
    isCreating.value = false
    expandedRuleId.value = rule.id
    // Populate form from rule
    formData.name = rule.name
    formData.triggerType = rule.triggerType
    formData.priority = rule.priority
    formData.isActive = rule.isActive
    formData.allowPushFallback = rule.allowPushFallback ?? false
    formData.conditions = rule.conditions.map(c => ({
      conditionType: c.conditionType,
      value: c.value,
      caseSensitive: c.caseSensitive,
      matchMode: c.matchMode
    }))
    formData.actions = rule.actions.map(a => ({
      actionType: a.actionType,
      content: a.content,
      sortOrder: a.sortOrder
    }))
  }

  function collapseRule() {
    expandedRuleId.value = null
    isCreating.value = false
    resetForm()
  }

  function startCreate() {
    expandedRuleId.value = null
    isCreating.value = true
    resetForm()
  }

  // Condition management
  function addCondition(conditionType: 'exact' | 'contains' | 'regex' | 'message_type', value: string) {
    if (!value.trim()) {return}
    formData.conditions.push({
      conditionType,
      value: value.trim(),
      caseSensitive: false,
      matchMode: 'any'
    })
  }

  function removeCondition(index: number) {
    formData.conditions.splice(index, 1)
  }

  // Action management
  function addAction(actionType: 'reply_text' | 'reply_image' | 'reply_flex') {
    const defaultContentMap = new Map<string, string>([
      ['reply_text', JSON.stringify({ text: '' })],
      ['reply_image', JSON.stringify({ url: '', previewUrl: '' })],
      ['reply_flex', JSON.stringify({})]
    ])
    formData.actions.push({
      actionType,
      content: defaultContentMap.get(actionType) ?? '',
      sortOrder: formData.actions.length
    })
  }

  function removeAction(index: number) {
    formData.actions.splice(index, 1)
    // Re-index sortOrder
    formData.actions.forEach((a, i) => { a.sortOrder = i })
  }

  function updateActionContent(index: number, content: string) {
    const action = formData.actions[index]
    if (action) {
      action.content = content
    }
  }

  /**
   * Optimistic save: updates store and collapses editor instantly,
   * then syncs to backend in the background. Rolls back on failure.
   */
  async function saveRule(): Promise<boolean | null> {
    // null: nothing was sent (second click after the editor closed, or this rule is still saving)
    if (!isCreating.value && !expandedRuleId.value) {return null}
    if (saving.value) {return null}
    if (!formData.name.trim()) {return false}

    const wasCreating = isCreating.value
    const editedRuleId = expandedRuleId.value

    const request: CreateRuleRequest = {
      name: formData.name,
      triggerType: formData.triggerType,
      priority: formData.priority,
      isActive: formData.isActive,
      allowPushFallback: formData.allowPushFallback,
      conditions: [...formData.conditions],
      actions: [...formData.actions]
    }

    // --- Optimistic: build a local preview rule ---
    const now = new Date().toISOString()
    const tempId = wasCreating ? -(Date.now()) : (editedRuleId as number)
    const optimisticRule: AutoReplyRule = {
      id: tempId,
      teamId: null,
      name: request.name,
      triggerType: request.triggerType,
      priority: request.priority ?? 100,
      isActive: request.isActive ?? true,
      allowPushFallback: request.allowPushFallback ?? false,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      conditions: (request.conditions ?? []).map((c, i) => ({
        id: -(i + 1),
        conditionType: c.conditionType,
        value: c.value,
        caseSensitive: c.caseSensitive ?? false,
        matchMode: c.matchMode ?? 'any'
      })),
      actions: (request.actions ?? []).map((a, i) => ({
        id: -(i + 1),
        actionType: a.actionType,
        content: a.content,
        sortOrder: a.sortOrder ?? i
      }))
    }

    // Snapshot previous state for rollback
    const previousRule = wasCreating
      ? null
      : store.rules.find(r => r.id === editedRuleId) ?? null
    const previousSnapshot = previousRule
      ? JSON.parse(JSON.stringify(previousRule)) as AutoReplyRule
      : null

    // --- Apply optimistic update instantly ---
    store.upsertRule(optimisticRule)
    collapseRule()
    pendingSaves.add(tempId)

    // --- Background sync to server ---
    try {
      let serverRule: AutoReplyRule
      if (wasCreating) {
        const response = await createRule(request, { scope: 'global' })
        serverRule = response.data
      } else {
        const response = await updateRule(editedRuleId as number, request as UpdateRuleRequest)
        serverRule = response.data
      }

      // Replace optimistic placeholder with server-confirmed data
      if (wasCreating) {
        // Swap tempId entry with real server rule
        const tempIdx = store.rules.findIndex(r => r.id === tempId)
        if (tempIdx !== -1) {
          store.rules.splice(tempIdx, 1, serverRule)
        } else if (!store.rules.some(r => r.id === serverRule.id)) {
          store.upsertRule(serverRule)
        }
      } else if (store.rules.some(r => r.id === editedRuleId)) {
        store.upsertRule(serverRule)
      }
      return true
    } catch {
      // --- Rollback on failure ---
      if (wasCreating) {
        const tempIdx = store.rules.findIndex(r => r.id === tempId)
        if (tempIdx !== -1) {
          store.rules.splice(tempIdx, 1)
          store.rulesPagination.total -= 1
        }
      } else if (previousSnapshot) {
        const current = store.rules.find(r => r.id === editedRuleId)
        // Only undo our own preview; a toggle made since then stays
        if (current?.updatedAt === now) {
          const toggled = current.isActive !== optimisticRule.isActive
          store.upsertRule({ ...previousSnapshot, isActive: toggled ? current.isActive : previousSnapshot.isActive })
        }
      }

      // Another editor is open: leave the user's work alone
      if (isCreating.value || expandedRuleId.value !== null) {return false}

      // Re-expand editor with the user's unsaved form data so they can retry
      isCreating.value = wasCreating
      expandedRuleId.value = wasCreating ? null : editedRuleId
      Object.assign(formData, {
        name: request.name,
        triggerType: request.triggerType,
        priority: request.priority,
        isActive: request.isActive,
        allowPushFallback: request.allowPushFallback,
        conditions: request.conditions,
        actions: request.actions
      })
      return false
    } finally {
      pendingSaves.delete(tempId)
    }
  }

  function dropRule(id: number): number {
    const index = store.rules.findIndex(r => r.id === id)
    if (index !== -1) {
      store.rules.splice(index, 1)
      store.rulesPagination.total -= 1
    }
    return index
  }

  async function removeRule(id: number): Promise<boolean> {
    // Optimistic: remove from local list instantly
    const removedRule = store.rules.find(r => r.id === id)
    const ruleIndex = dropRule(id)
    if (expandedRuleId.value === id) {
      collapseRule()
    }

    try {
      const response = await deleteRule(id)
      if (response?.success === false) {throw new Error(response.message)}
      // A poll during the request may have brought it back
      dropRule(id)
      return true
    } catch {
      // Rollback: restore removed rule at original position
      if (removedRule && !store.rules.some(r => r.id === id)) {
        store.rules.splice(ruleIndex, 0, removedRule)
        store.rulesPagination.total += 1
      }
      return false
    }
  }

  /** null: ignored (double click, or the rule is still being created) */
  async function toggleRuleActive(rule: AutoReplyRule): Promise<boolean | null> {
    if (rule.id < 0 || store.togglingRuleIds.has(rule.id)) {return null}

    const target = !(store.rules.find(r => r.id === rule.id) ?? rule).isActive
    // Keep an open editor in step, or saving it would revert the toggle
    if (expandedRuleId.value === rule.id) {formData.isActive = target}

    const success = await store.toggleRuleActive(rule.id)
    if (!success && expandedRuleId.value === rule.id && formData.isActive === target) {
      formData.isActive = !target
    }
    return success
  }

  return {
    expandedRuleId,
    isCreating,
    saving,
    formData,
    expandRule,
    collapseRule,
    startCreate,
    addCondition,
    removeCondition,
    addAction,
    removeAction,
    updateActionContent,
    saveRule,
    removeRule,
    toggleRuleActive
  }
}
