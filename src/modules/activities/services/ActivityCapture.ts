// Activities Module - Capture helper for reversible activity logging

import type { CreateActivityRequest } from '../types/interfaces'
import { irreversibleDetails, reversibleDetails, type RestorePlan } from '../utils/reversible'

export interface ReversibleCapture extends RestorePlan {
  request: CreateActivityRequest
}

export class ActivityCapture {
  constructor(private db: D1Database) {}

  buildReversibleLog(capture: ReversibleCapture, opts?: { onlyIfPreviousChanged?: boolean }): D1PreparedStatement {
    return this.insert(capture.request, reversibleDetails(capture), opts)
  }

  buildIrreversibleLog(
    req: CreateActivityRequest & { reason: string },
    opts?: { onlyIfPreviousChanged?: boolean }
  ): D1PreparedStatement {
    return this.insert(req, irreversibleDetails(req.reason), opts)
  }

  /**
   * `onlyIfPreviousChanged` makes the row conditional on the statement just before it in the
   * same batch having changed a row (`changes() > 0`), so a guarded UPDATE that matched
   * nothing leaves no activity behind. Place it directly after that UPDATE.
   */
  private insert(
    req: CreateActivityRequest,
    restoreDetails: Record<string, unknown>,
    opts?: { onlyIfPreviousChanged?: boolean }
  ): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO activities
           (user_id, user_name, user_role, action, resource_type, resource_id, details, ip_address, user_agent, created_at)
         ${opts?.onlyIfPreviousChanged
           ? 'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0'
           : 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'}`
      )
      .bind(
        req.userId,
        req.userName,
        req.userRole,
        req.action,
        req.resourceType,
        req.resourceId ?? null,
        JSON.stringify({ ...req.details, ...restoreDetails }),
        req.ipAddress ?? null,
        req.userAgent ?? null,
        new Date().toISOString()
      )
  }

  async logOnly(stmt: D1PreparedStatement): Promise<number | null> {
    const result = await stmt.run()
    const rowId = result.meta?.last_row_id
    return typeof rowId === 'number' ? rowId : null
  }
}
