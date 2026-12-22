import { RESTORE_WINDOW_DAYS } from '@/constants/limits'
import { DAY_MS } from '@/utils/taipei-time'

export interface RestorePlan {
  /** Key in RestoreRegistry */
  restoreHandler: string
  previousState: Record<string, unknown>
  newState: Record<string, unknown>
  expiresInMs?: number
  requiresAdmin?: boolean
}

/** The `details` fields that let POST /api/activities/:id/restore undo the operation. */
export function reversibleDetails(plan: RestorePlan): Record<string, unknown> {
  return {
    reversible: true,
    restoreHandler: plan.restoreHandler,
    previousState: plan.previousState,
    newState: plan.newState,
    restorePolicy: {
      expiresAt: new Date(Date.now() + (plan.expiresInMs ?? RESTORE_WINDOW_DAYS * DAY_MS)).toISOString(),
      requiresAdmin: plan.requiresAdmin ?? false
    },
    restoredByActivityId: null
  }
}

/** For an operation that cannot be undone; the reason is shown to the admin. */
export function irreversibleDetails(reason: string): Record<string, unknown> {
  return { reversible: false, irreversibleReason: reason }
}
