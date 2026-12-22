// Activities Module - Core Activity Service
// 活動模組 - 核心活動記錄服務

import { eq, and, gte, lte, desc, count, type SQL } from 'drizzle-orm'
import { createDbClient } from '@/db/drizzle-factory'
import { activities } from '@/db/schema'
import {
  ActivityLog,
  CreateActivityRequest,
  ActivityQueryParams,
  ActivityListResponse
} from '../types/interfaces'
import { ActivityValidator } from '@modules/activities/utils/validators'
import { ACTIVITY_ACTIONS } from '@modules/activities/constants/actions'
import { RESOURCE_TYPES } from '@modules/activities/constants/resources'
import { nowISO } from '@/utils/timestamp'
import { createContextLogger } from '@/utils/logger'

const log = createContextLogger('ActivityService')

export class ActivityService {
  constructor(private db: D1Database) {}

  /**
   * 記錄活動
   */
  async logActivity(request: CreateActivityRequest): Promise<ActivityLog | null> {
    try {
      // 驗證請求數據
      const validationErrors = ActivityValidator.validateCreateRequest(request)
      if (validationErrors.length > 0) {
        log.warn('Validation failed', { errors: validationErrors })
        return null
      }

      const drizzleDb = createDbClient(this.db)
      const timestamp = nowISO()

      const result = await drizzleDb
        .insert(activities)
        .values({
          userId: request.userId,
          userName: request.userName,
          userRole: request.userRole,
          action: request.action,
          resourceType: request.resourceType,
          resourceId: request.resourceId || null,
          details: request.details ? JSON.stringify(request.details) : null,
          ipAddress: request.ipAddress || null,
          userAgent: request.userAgent || null,
          createdAt: timestamp
        })
        .returning({ id: activities.id })

      const createdActivity: ActivityLog = {
        id: result[0]?.id || 0,
        userId: request.userId,
        userName: request.userName,
        userRole: request.userRole,
        action: request.action,
        resourceType: request.resourceType,
        resourceId: request.resourceId,
        details: request.details,
        ipAddress: request.ipAddress,
        userAgent: request.userAgent,
        createdAt: timestamp
      }

      log.info('Activity logged', { id: createdActivity.id })
      return createdActivity
    } catch (error) {
      log.error('Failed to log activity', {}, error as Error)
      // 不拋出錯誤，避免影響主要業務流程
      return null
    }
  }

  /** 驗證查詢參數並組出篩選條件（列表與匯出共用） */
  private buildFilter(params: ActivityQueryParams): SQL | undefined {
    const validationErrors = ActivityValidator.validateQueryParams(params)
    if (validationErrors.length > 0) {
      throw new Error(`Invalid query parameters: ${validationErrors.map(e => e.message).join(', ')}`)
    }

    const { userId, action, resourceType, resourceId, startDate, endDate } = params
    return and(
      userId ? eq(activities.userId, userId) : undefined,
      action ? eq(activities.action, action) : undefined,
      resourceType ? eq(activities.resourceType, resourceType) : undefined,
      resourceId ? eq(activities.resourceId, resourceId) : undefined,
      startDate ? gte(activities.createdAt, startDate) : undefined,
      endDate ? lte(activities.createdAt, endDate) : undefined
    )
  }

  /** 匯出用：最新的 `limit` 筆原始記錄，details 保持資料庫中的 JSON 字串 */
  async getRowsForExport(params: ActivityQueryParams, limit: number) {
    return createDbClient(this.db)
      .select()
      .from(activities)
      .where(this.buildFilter(params))
      .orderBy(desc(activities.createdAt), desc(activities.id))
      .limit(limit)
  }

  /**
   * 獲取活動記錄列表
   */
  async getActivities(params: ActivityQueryParams = {}): Promise<ActivityListResponse> {
    const whereCondition = this.buildFilter(params)
    const { page = 1, pageSize = 50 } = params
    const drizzleDb = createDbClient(this.db)

    // 獲取總數
    const [totalResult] = await drizzleDb
      .select({ count: count() })
      .from(activities)
      .where(whereCondition)

    const total = totalResult?.count || 0
    const totalPages = Math.ceil(total / pageSize)
    const offset = (page - 1) * pageSize

    // 獲取活動記錄
    const activityList = await drizzleDb
      .select()
      .from(activities)
      .where(whereCondition)
      .orderBy(desc(activities.createdAt))
      .limit(pageSize)
      .offset(offset)

    const items: ActivityLog[] = activityList.map(row => ({
      id: row.id,
      userId: row.userId,
      userName: row.userName,
      userRole: row.userRole,
      action: row.action,
      resourceType: row.resourceType,
      resourceId: row.resourceId ?? undefined,
      details: row.details ? JSON.parse(row.details) : undefined,
      ipAddress: row.ipAddress ?? undefined,
      userAgent: row.userAgent ?? undefined,
      createdAt: row.createdAt || nowISO()
    }))

    return {
      items,
      total,
      page,
      pageSize,
      totalPages
    }
  }

  /**
   * 批次記錄活動
   */
  async logBatchActivities(requests: CreateActivityRequest[]): Promise<ActivityLog[]> {
    const results: ActivityLog[] = []

    for (const request of requests) {
      const result = await this.logActivity(request)
      if (result) {
        results.push(result)
      }
    }

    return results
  }

  /**
   * 檢查活動是否存在
   */
  async activityExists(id: number): Promise<boolean> {
    const drizzleDb = createDbClient(this.db)
    const result = await drizzleDb
      .select({ id: activities.id })
      .from(activities)
      .where(eq(activities.id, id))
      .limit(1)

    return result.length > 0
  }

  // 導出常數供外部使用
  static get ACTIONS() {
    return ACTIVITY_ACTIONS
  }

  static get RESOURCE_TYPES() {
    return RESOURCE_TYPES
  }
}
