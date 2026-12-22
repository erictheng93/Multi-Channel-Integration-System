// Activities Module - Activity Statistics Service
// 活動模組 - 活動統計分析服務

import { notSystemAgent } from '@/constants/system-agent';
import { createDbClient } from '@/db/drizzle-factory'
import { sql, gte, count, countDistinct, desc, and, type SQL } from 'drizzle-orm'
import { activities } from '@/db/schema'
import { ActivityOverview } from '@modules/activities/types/interfaces'
import { nowISO } from '@/utils/timestamp'

export class ActivityStatsService {
  constructor(private db: D1Database) {}

  /**
   * Distinct acting users, and activities an admin can still undo, within a period.
   * Restorable = reversible, not yet restored, restore window still open. json_valid guards each
   * json_extract (a malformed details value would otherwise fail the whole query).
   */
  private async countActiveAndRestorable(
    drizzleDb: ReturnType<typeof createDbClient>,
    period: SQL
  ): Promise<{ activeUserCount: number; restorableCount: number }> {
    const nowStr = nowISO()
    const [active, restorable] = await Promise.all([
      drizzleDb.select({ count: countDistinct(activities.userId) }).from(activities).where(and(period, notSystemAgent(activities.userId))),
      drizzleDb
        .select({ count: count() })
        .from(activities)
        .where(and(
          period,
          sql`CASE WHEN json_valid(${activities.details}) THEN
                json_extract(${activities.details}, '$.reversible') = 1
                AND json_extract(${activities.details}, '$.restoredByActivityId') IS NULL
                AND json_extract(${activities.details}, '$.restorePolicy.expiresAt') > ${nowStr}
              ELSE 0 END`
        ))
    ])
    return { activeUserCount: active[0]?.count || 0, restorableCount: restorable[0]?.count || 0 }
  }

  /**
   * 獲取活動統計概覽
   */
  async getOverview(days = 7): Promise<ActivityOverview> {
    const startDate = new Date()
    startDate.setDate(startDate.getDate() - days)
    const startDateStr = startDate.toISOString()

    const drizzleDb = createDbClient(this.db)

    // 總活動數
    const totalResult = await drizzleDb
      .select({ count: count() })
      .from(activities)
      .where(gte(activities.createdAt, startDateStr))

    // 按操作類型統計
    const actionStats = await drizzleDb
      .select({
        action: activities.action,
        count: count().as('count')
      })
      .from(activities)
      .where(gte(activities.createdAt, startDateStr))
      .groupBy(activities.action)
      .orderBy(desc(sql`count`))

    // 按用戶統計
    const userStats = await drizzleDb
      .select({
        userName: activities.userName,
        userRole: activities.userRole,
        count: count().as('count')
      })
      .from(activities)
      .where(and(gte(activities.createdAt, startDateStr), notSystemAgent(activities.userId)))
      .groupBy(activities.userId, activities.userName, activities.userRole)
      .orderBy(desc(sql`count`))
      .limit(10)

    // 按日期統計
    const dailyStats = await drizzleDb
      .select({
        // Taipei calendar day (UTC+8, no DST)
        date: sql`DATE(${activities.createdAt}, '+8 hours')`.as('date'),
        count: count().as('count')
      })
      .from(activities)
      .where(gte(activities.createdAt, startDateStr))
      .groupBy(sql`DATE(${activities.createdAt}, '+8 hours')`)
      .orderBy(sql`date DESC`)

    const { activeUserCount, restorableCount } = await this.countActiveAndRestorable(
      drizzleDb,
      gte(activities.createdAt, startDateStr)
    )

    return {
      totalActivities: totalResult[0]?.count || 0,
      activeUserCount,
      restorableCount,
      actionStats: actionStats.reduce((acc: Record<string, number>, row) => {
        acc[row.action] = row.count
        return acc
      }, {} as Record<string, number>),
      topUsers: userStats.map((row) => ({
        userName: row.userName,
        userRole: row.userRole,
        count: row.count
      })),
      dailyStats: dailyStats.map((row) => ({
        date: String(row.date),
        count: row.count
      })),
      period: {
        days,
        startDate: startDateStr,
        endDate: nowISO()
      }
    }
  }
}
