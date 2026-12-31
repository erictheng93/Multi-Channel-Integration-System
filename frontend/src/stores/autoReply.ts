/**
 * Auto-Reply Store
 * Manages auto-reply state using Pinia
 */

import { defineStore } from 'pinia'
import { ref, reactive } from 'vue'
import {
  getRules,
  getSchedules,
  getLogs,
  getAutoReplyStats,
  updateRule,
  type AutoReplyRule,
  type AutoReplySchedule,
  type AutoReplyLog,
  type AutoReplyStats
} from '@/api/autoReply'

export const useAutoReplyStore = defineStore('autoReply', () => {
  // State
  const rules = ref<AutoReplyRule[]>([])
  const schedules = ref<AutoReplySchedule[]>([])
  const logs = ref<AutoReplyLog[]>([])
  const rulesPagination = ref<{ page: number; limit: number; total: number }>({
    page: 1,
    limit: 20,
    total: 0
  })
  const logsPagination = ref<{ page: number; limit: number; total: number }>({
    page: 1,
    limit: 20,
    total: 0
  })
  const todayReplyCount = ref(0)
  // Server-computed stats for today (Asia/Taipei) and the team's business-hours state
  const statsSnapshot = ref<AutoReplyStats | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  // Track in-flight toggle requests to prevent double-clicks
  const togglingRuleIds = reactive(new Set<number>())

  // Actions
  async function fetchRules(params?: {
    teamId?: number
    page?: number
    pageSize?: number
    scope?: string
  }) {
    loading.value = true
    error.value = null

    try {
      const response = await getRules(params)
      rules.value = response.data.items
      rulesPagination.value = response.data.pagination
      return response
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to fetch auto-reply rules'
      throw err
    } finally {
      loading.value = false
    }
  }


  async function fetchSchedules(params?: {
    teamId?: number
  }) {
    loading.value = true
    error.value = null

    try {
      const response = await getSchedules(params)
      schedules.value = response.data
      return response
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to fetch auto-reply schedules'
      throw err
    } finally {
      loading.value = false
    }
  }

  async function fetchLogs(params?: {
    teamId?: number
    page?: number
    pageSize?: number
    ruleId?: number
    platform?: string
  }) {
    loading.value = true
    error.value = null

    try {
      const response = await getLogs(params)
      logs.value = response.data.items
      logsPagination.value = response.data.pagination
      todayReplyCount.value = response.data.todayTotal
      return response
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to fetch auto-reply logs'
      throw err
    } finally {
      loading.value = false
    }
  }

  /**
   * Optimistic toggle: flips local state instantly, syncs to backend,
   * rolls back on failure. Prevents double-click via togglingRuleIds guard.
   */
  async function toggleRuleActive(ruleId: number): Promise<boolean> {
    // Double-click guard: skip if already toggling this rule
    if (togglingRuleIds.has(ruleId)) {return false}

    const rule = rules.value.find(r => r.id === ruleId)
    if (!rule) {return false}

    const previousValue = rule.isActive
    const newValue = !previousValue

    // Optimistic update — UI flips instantly
    rule.isActive = newValue
    togglingRuleIds.add(ruleId)

    try {
      await updateRule(ruleId, { isActive: newValue })
      return true
    } catch {
      // A poll may have replaced the object: look it up again and undo only our value
      const current = rules.value.find(r => r.id === ruleId)
      if (current?.isActive === newValue) {current.isActive = previousValue}
      return false
    } finally {
      togglingRuleIds.delete(ruleId)
    }
  }

  function isToggling(ruleId: number): boolean {
    return togglingRuleIds.has(ruleId)
  }

  /**
   * Insert or replace a single rule in the local list using the API response.
   * - Update: find by id and replace in-place (preserves list position)
   * - Create: push to front and bump pagination total
   */
  function upsertRule(rule: AutoReplyRule) {
    const idx = rules.value.findIndex(r => r.id === rule.id)
    if (idx !== -1) {
      rules.value.splice(idx, 1, rule)
    } else {
      rules.value.unshift(rule)
      rulesPagination.value.total += 1
    }
  }

  /**
   * Silent fetches for background stats polling.
   * These do NOT set loading=true so the UI won't flash.
   */
  async function silentFetchRules(params?: {
    teamId?: number
    page?: number
    pageSize?: number
    scope?: string
  }) {
    try {
      const response = await getRules(params)
      rules.value = response.data.items
      rulesPagination.value = response.data.pagination
    } catch {
      // Silently ignore — stats polling should not disrupt UI
    }
  }

  /** Stats are secondary: a failure keeps the previous snapshot instead of breaking the page */
  async function fetchStats(params?: { teamId?: number }) {
    try {
      statsSnapshot.value = await getAutoReplyStats(params)
    } catch {
      // keep last snapshot
    }
  }

  async function silentFetchLogs(params?: {
    teamId?: number
    page?: number
    pageSize?: number
    ruleId?: number
    platform?: string
    dateFrom?: string
  }) {
    try {
      const response = await getLogs(params)
      logs.value = response.data.items
      logsPagination.value = response.data.pagination
      todayReplyCount.value = response.data.todayTotal
    } catch {
      // Silently ignore — stats polling should not disrupt UI
    }
  }


  function $reset() {
    rules.value = []
    schedules.value = []
    logs.value = []
    rulesPagination.value = { page: 1, limit: 20, total: 0 }
    logsPagination.value = { page: 1, limit: 20, total: 0 }
    todayReplyCount.value = 0
    statsSnapshot.value = null
    loading.value = false
    error.value = null
    togglingRuleIds.clear()
  }

  return {
    // State
    rules,
    schedules,
    logs,
    rulesPagination,
    logsPagination,
    todayReplyCount,
    statsSnapshot,
    loading,
    error,
    togglingRuleIds,

    // Actions
    fetchRules,
    fetchSchedules,
    fetchLogs,
    silentFetchRules,
    silentFetchLogs,
    fetchStats,
    upsertRule,
    toggleRuleActive,
    isToggling,
    $reset
  }
})
