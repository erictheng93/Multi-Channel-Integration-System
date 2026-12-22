// Activities Module - Activity Handler
// 活動模組 - 活動記錄處理器

import { Context } from 'hono'
import type { Bindings, JWTPayload } from '@/types'
import type { ActivityQueryParams } from '@modules/activities/types/interfaces'
import { BULK_OPERATION_LIMITS } from '@/constants/limits'
import { escapeCsvField } from '@/utils/csv'
import { nowMs } from '@/utils/timestamp'
import { ActivityService } from '@modules/activities/services/ActivityService'
import { ActivityStatsService } from '@modules/activities/services/ActivityStatsService'
import {
  errorResponse,
  validationErrorResponse
} from '@/utils/api-response'
import { HTTP_STATUS } from '@/constants/http-status'
import { createContextLogger } from '@/utils/logger'
import { activityContracts } from '@shared/api-contracts'
import { contractJson } from '@/utils/api-contract-response'

const log = createContextLogger('ActivityHandler')

const EXPORT_LIMIT = BULK_OPERATION_LIMITS.EXPORT_MAX_RECORDS

/** 列表與匯出共用的篩選；權限：只有 admin 可以查看所有活動，其他用戶只能查看自己的 */
function readFilters(c: Context<{ Bindings: Bindings }>, payload: JWTPayload): ActivityQueryParams {
  return {
    userId: payload.role === 'admin' ? c.req.query('userId') : String(payload.userId),
    action: c.req.query('action'),
    resourceType: c.req.query('resourceType'),
    startDate: c.req.query('startDate'),
    endDate: c.req.query('endDate')
  }
}

export class ActivityHandler {
  private activityService: ActivityService
  private statsService: ActivityStatsService

  constructor(database: D1Database) {
    this.activityService = new ActivityService(database)
    this.statsService = new ActivityStatsService(database)
  }

  /**
   * 獲取活動記錄列表
   */
  async list(c: Context<{ Bindings: Bindings }>) {
    try {
      const payload = c.get('jwtPayload')
      if (!payload) {
        return errorResponse(c, 'Unauthorized', HTTP_STATUS.UNAUTHORIZED)
      }

      // 解析查詢參數
      const page = parseInt(c.req.query('page') || '1')
      const pageSize = Math.min(parseInt(c.req.query('pageSize') || '50'), 100)
      const params = { ...readFilters(c, payload), page, pageSize }

      const result = await this.activityService.getActivities(params)

      return contractJson(c, activityContracts.list, {
        success: true,
        data: {
          items: result.items,
          page: result.page,
          pageSize: result.pageSize,
          total: result.total,
          totalPages: result.totalPages,
          hasMore: result.page < result.totalPages
        }
      })
    } catch (error) {
      log.error('Failed to get activities', {}, error instanceof Error ? error : String(error))
      if (error instanceof Error && error.message.includes('Invalid query parameters')) {
        return validationErrorResponse(c, [
          { field: 'query', message: error.message, value: null }
        ])
      }
      return errorResponse(c, 'Failed to get activities', HTTP_STATUS.INTERNAL_SERVER_ERROR)
    }
  }

  /**
   * 匯出活動記錄 (CSV)，篩選與權限和列表相同
   */
  async exportCsv(c: Context<{ Bindings: Bindings }>) {
    try {
      const payload = c.get('jwtPayload')
      if (!payload) {
        return errorResponse(c, 'Unauthorized', HTTP_STATUS.UNAUTHORIZED)
      }

      const rows = await this.activityService.getRowsForExport(readFilters(c, payload), EXPORT_LIMIT + 1)
      if (rows.length > EXPORT_LIMIT) {
        // 稽核記錄不可默默截斷：請使用者縮小範圍
        return errorResponse(c, {
          code: 'EXPORT_TOO_LARGE',
          message: `More than ${EXPORT_LIMIT} activities match; narrow the filters`
        }, HTTP_STATUS.BAD_REQUEST)
      }

      const lines = rows.map(row => [
        row.id, row.createdAt, row.userId, row.userName, row.userRole, row.action,
        row.resourceType, row.resourceId, row.ipAddress, row.userAgent, row.details
      ].map(escapeCsvField).join(','))
      const header = 'ID,Created At,User ID,User Name,User Role,Action,Resource Type,Resource ID,IP Address,User Agent,Details'

      // BOM：Excel 才會以 UTF-8 開啟中文
      return new Response(`\uFEFF${[header, ...lines].join('\n')}`, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="activities_export_${nowMs()}.csv"`
        }
      })
    } catch (error) {
      log.error('Failed to export activities', {}, error instanceof Error ? error : String(error))
      if (error instanceof Error && error.message.includes('Invalid query parameters')) {
        return validationErrorResponse(c, [
          { field: 'query', message: error.message, value: null }
        ])
      }
      return errorResponse(c, 'Failed to export activities', HTTP_STATUS.INTERNAL_SERVER_ERROR)
    }
  }

  /**
   * 獲取活動統計概覽（僅限 admin）
   */
  async getOverview(c: Context<{ Bindings: Bindings }>) {
    try {
      const payload = c.get('jwtPayload')
      if (!payload || payload.role !== 'admin') {
        return errorResponse(c, 'Forbidden', HTTP_STATUS.FORBIDDEN)
      }

      const days = parseInt(c.req.query('days') || '7')
      const overview = await this.statsService.getOverview(days)

      return contractJson(c, activityContracts.getOverview, {
        success: true,
        data: {
          ...overview,
          topUsers: overview.topUsers.map((user) => ({
            user_name: user.userName,
            user_role: user.userRole,
            count: user.count
          }))
        }
      })
    } catch (error) {
      log.error('Failed to get activity overview', {}, error instanceof Error ? error : String(error))
      return errorResponse(c, 'Failed to get activity overview', HTTP_STATUS.INTERNAL_SERVER_ERROR)
    }
  }
}

// 創建處理器實例的工廠函數
export const createActivityHandler = (database: D1Database) => {
  return new ActivityHandler(database)
}

// 導出傳統的處理器對象格式（向後兼容）
export const activityHandler = {
  list: (c: Context<{ Bindings: Bindings }>) => createActivityHandler(c.env.DB).list(c),
  exportCsv: (c: Context<{ Bindings: Bindings }>) => createActivityHandler(c.env.DB).exportCsv(c),
  getOverview: (c: Context<{ Bindings: Bindings }>) => createActivityHandler(c.env.DB).getOverview(c)
}
