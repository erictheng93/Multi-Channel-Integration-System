import { ref } from 'vue'
import { activitiesApi } from '@/api/activities'
import type { MidChange } from '@/components/activity/types'

export type RestoreOutcome =
  | { kind: 'success'; restoredByActivityId: number | undefined }
  | { kind: 'conflict'; midChanges: MidChange[] }
  | { kind: 'in-progress'; retryAfterMs: number }
  | { kind: 'already-restored'; byActivityId: number | undefined }
  | { kind: 'expired' }
  | { kind: 'not-reversible'; reason: string }
  | { kind: 'forbidden'; code?: string }
  | { kind: 'unauthenticated' }
  | { kind: 'error'; message: string }

/** What to tell the admin; server text is never shown because it can be an SQL error. */
export function restoreFailureMessage(outcome: Exclude<RestoreOutcome, { kind: 'success' | 'conflict' }>): string {
  switch (outcome.kind) {
    case 'in-progress': return '另一個請求正在還原這筆操作，請稍後重新整理查看結果。'
    case 'already-restored': return '這筆操作已經還原過了，請重新整理。'
    case 'expired': return '已超過可還原的期限。'
    case 'unauthenticated': return '登入已過期，請重新登入後再試。'
    case 'forbidden':
      return outcome.code === 'CANNOT_RESTORE_SELF'
        ? '這會變更你自己的角色或啟用狀態，請由其他管理員還原。'
        : '只有管理員可以還原操作。'
    case 'not-reversible':
      if (outcome.reason === 'EMAIL_IN_USE') {return '原本的 email 已被其他成員使用，請先更改該成員的 email。'}
      if (outcome.reason === 'TEAM_DELETED') {return '原本指派的團隊已被刪除，請先還原該團隊。'}
      if (outcome.reason === 'TEAM_IN_USE') {return '這個團隊已有成員或對話，請改用「刪除團隊」，之後仍可還原。'}
      return outcome.reason === 'RESOURCE_NOT_FOUND'
        ? '相關資料已不存在，無法還原。'
        : '這筆紀錄的資料不足，無法還原。'
    case 'error': return '還原失敗，資料沒有變更。請稍後再試。'
  }
}

const optimisticRestoredIds = ref<Set<number>>(new Set())

function setOptimistic(activityId: number, restored: boolean) {
  const next = new Set(optimisticRestoredIds.value)
  if (restored) {
    next.add(activityId)
  } else {
    next.delete(activityId)
  }
  optimisticRestoredIds.value = next
}

export function useRestoreActivity() {
  const isRestoring = ref(false)

  function isOptimisticallyRestored(activityId: number): boolean {
    return optimisticRestoredIds.value.has(activityId)
  }

  async function attemptRestore(activityId: number, force = false): Promise<RestoreOutcome> {
    isRestoring.value = true
    setOptimistic(activityId, true)

    try {
      const result = await activitiesApi.restore(activityId, { force })

      if (result.success && result.status === 200) {
        return { kind: 'success', restoredByActivityId: result.data?.restoredByActivityId }
      }

      if (result.status === 401) {return { kind: 'unauthenticated' }}
      if (result.status === 403) {return { kind: 'forbidden', code: result.code }}
      if (result.status === 410) {return { kind: 'expired' }}
      if (result.status === 422) {
        return { kind: 'not-reversible', reason: result.code ?? 'unknown' }
      }

      if (result.status === 409) {
        if (result.code === 'RESTORE_CONFLICT') {
          return { kind: 'conflict', midChanges: result.data?.midChanges ?? [] }
        }
        if (result.code === 'RESTORE_IN_PROGRESS') {
          return { kind: 'in-progress', retryAfterMs: result.data?.retryAfterMs ?? 2000 }
        }
        if (result.code === 'ALREADY_RESTORED') {
          return { kind: 'already-restored', byActivityId: result.data?.restoredByActivityId }
        }
      }

      return { kind: 'error', message: result.error ?? `HTTP ${result.status}` }
    } finally {
      isRestoring.value = false
    }
  }

  async function attemptRestoreWithRollback(
    activityId: number,
    force = false,
  ): Promise<RestoreOutcome> {
    const outcome = await attemptRestore(activityId, force)
    if (outcome.kind !== 'success') {
      setOptimistic(activityId, false)
    }
    return outcome
  }

  return {
    isRestoring,
    optimisticRestoredIds,
    isOptimisticallyRestored,
    attemptRestore: attemptRestoreWithRollback,
  }
}
