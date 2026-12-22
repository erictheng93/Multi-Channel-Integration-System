// Activities Module - Activity Handler
// 活動模組 - 活動記錄處理器

import { Context } from 'hono'
import type { Bindings } from '@/types'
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
import { escapeCsvField } from '@/utils/csv'
import { TAIPEI_OFFSET_MS } from '@/utils/taipei-time'
import type { ActivityLog } from '@modules/activities/types/interfaces'

const log = createContextLogger('ActivityHandler')

const EXPORT_PAGE_SIZE = 1000
const EXPORT_MAX_ROWS = 5000

const taipeiDateTime = (iso: string): string => {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? iso : new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ')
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
      const params = { page, pageSize, ...this.filtersFor(c, payload) }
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
   * 匯出活動記錄 (CSV)，權限與篩選條件同列表
   */
  async export(c: Context<{ Bindings: Bindings }>) {
    try {
      const payload = c.get('jwtPayload')
      if (!payload) {
        return errorResponse(c, 'Unauthorized', HTTP_STATUS.UNAUTHORIZED)
      }

      const filters = this.filtersFor(c, payload)
      const items: ActivityLog[] = []
      let total = 0
      for (let page = 1; page <= EXPORT_MAX_ROWS / EXPORT_PAGE_SIZE; page++) {
        const result = await this.activityService.getActivities({ ...filters, page, pageSize: EXPORT_PAGE_SIZE })
        items.push(...result.items)
        total = result.total
        if (page >= result.totalPages) break
      }

      const rows = items.map(item => [
        taipeiDateTime(item.createdAt),
        item.userName,
        item.userRole,
        item.action,
        item.resourceType,
        item.resourceId,
        item.details === undefined ? '' : JSON.stringify(item.details),
        item.ipAddress
      ])
      const header = ['時間（台北）', '使用者', '角色', '操作', '資源類型', '資源 ID', '詳細內容', 'IP']
      // The BOM makes Excel read the file as UTF-8
      const csv = `\uFEFF${[header, ...rows].map(row => row.map(escapeCsvField).join(',')).join('\n')}`

      const headers: Record<string, string> = {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="activity-log.csv"'
      }
      if (total > items.length) {
        headers['X-Export-Truncated'] = String(items.length)
        headers['Access-Control-Expose-Headers'] = 'X-Export-Truncated'
      }
      return c.body(csv, HTTP_STATUS.OK, headers)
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

  /** 列表與匯出共用的篩選條件：只有 admin 可以查看所有活動，其他用戶只能查看自己的 */
  private filtersFor(c: Context<{ Bindings: Bindings }>, payload: { role: string; userId: number | string }) {
    const userId = payload.role === 'admin' ? c.req.query('userId') : String(payload.userId)
    const action = c.req.query('action')
    const resourceType = c.req.query('resourceType')
    const startDate = c.req.query('startDate')
    const endDate = c.req.query('endDate')
    return {
      ...(userId !== undefined && { userId }),
      ...(action !== undefined && { action }),
      ...(resourceType !== undefined && { resourceType }),
      ...(startDate !== undefined && { startDate }),
      ...(endDate !== undefined && { endDate })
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
  getOverview: (c: Context<{ Bindings: Bindings }>) => createActivityHandler(c.env.DB).getOverview(c),
  export: (c: Context<{ Bindings: Bindings }>) => createActivityHandler(c.env.DB).export(c)
}
