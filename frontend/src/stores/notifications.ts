// frontend/src/stores/notifications.ts
// 通知系統 Pinia Store

import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import {
  notificationApi,
  type Notification,
  type NotificationStats,
  type NotificationType,
  type NotificationPriority,
  type NotificationListParams
} from '@/api/notifications'
import { isInformationalNotificationType } from '@shared/api-contracts'
import { translateError } from '@/utils/error-handler'
import { nowISO } from '@/utils/timestamp'
import { createLogger } from '@/utils/logger'
import { createVisibleInterval, type VisibleInterval } from '@/utils/visibleInterval'

const frontendLogger = createLogger('notifications')

export const useNotificationsStore = defineStore('notifications', () => {
  // ==================== State ====================
  const notifications = ref<Notification[]>([])
  const recentNotifications = ref<Notification[]>([])
  const stats = ref<NotificationStats | null>(null)
  const unreadCount = ref(0)

  // Loading states
  const loading = ref(false)
  const refreshing = ref(false)
  const loadingMore = ref(false)

  // Error state
  const error = ref<string | null>(null)
  // Unlike `error` (a 5 s message), stays set until a list load succeeds
  const loadFailed = ref(false)

  // Pagination
  const pagination = ref({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 0
  })

  // Filters
  const filters = ref<NotificationListParams>({
    type: undefined,
    priority: undefined,
    isRead: undefined
  })

  // Polling
  let pollingInterval: VisibleInterval | null = null
  const pollingEnabled = ref(false)

  // ==================== Computed ====================
  const unreadNotifications = computed(() =>
    notifications.value.filter(n => !n.isRead)
  )

  // Anything unread at all, informational included (the badge count alone would hide mark-all-read for those)
  const hasUnread = computed(() => unreadCount.value > 0 || (stats.value?.unread ?? 0) > 0)

  const groupedByType = computed(() => {
    const groups: Record<NotificationType, Notification[]> = {
      new_message: [],
      conversation_assigned: [],
      conversation_transferred: [],
      mention: [],
      system: [],
      customer_responded: [],
      task_reminder: [],
      'agent_removed_from_team': [],  // Agent 被移出團隊通知
      'customer_followed': [], //  新客戶加入通知
      'new_conversation': [] //  新對話創建通知
    }

    notifications.value.forEach(n => {
      if (groups[n.type]) {
        groups[n.type].push(n)
      }
    })

    return groups
  })

  const urgentNotifications = computed(() =>
    notifications.value.filter(n => n.priority === 'urgent' && !n.isRead)
  )

  const canLoadMore = computed(() =>
    pagination.value.page < pagination.value.totalPages && !loadingMore.value
  )

  // ==================== Utility Functions ====================
  const clearError = () => {
    error.value = null
  }

  const handleError = (err: unknown, defaultMessage: string) => {
    console.error('[NotificationsStore]', err)
    error.value = translateError(err, defaultMessage)
    setTimeout(clearError, 5000)
  }

  // ==================== Actions ====================

  // ==================== Optimistic write bookkeeping ====================
  const pendingDeletes = new Set<string>()
  const pendingReads = new Set<string>()
  // Bumped when the server replaces stats: its numbers must not be "undone" afterwards
  let statsVersion = 0

  const countsInBadge = (n: Notification) => !isInformationalNotificationType(n.type)
  // The list and the recent list hold separate copies of the same notification
  const copiesOf = (id: string) =>
    [notifications.value, recentNotifications.value].flatMap(list => list.filter(n => n.id === id))
  const withoutPendingDeletes = (items: Notification[]) => items.filter(n => !pendingDeletes.has(n.id))

  const shiftStats = (n: Notification, total: number, unread: number) => {
    const current = stats.value
    if (!current) {return}
    const bump = <K extends string>(groups: Record<K, { total: number; unread: number }>, key: K) => {
      const group = groups?.[key]
      return group ? { ...groups, [key]: { total: group.total + total, unread: group.unread + unread } } : groups
    }
    stats.value = {
      ...current,
      total: current.total + total,
      unread: current.unread + unread,
      badgeUnread: current.badgeUnread + (countsInBadge(n) ? unread : 0),
      byType: bump(current.byType, n.type),
      byPriority: bump(current.byPriority, n.priority)
    }
  }

  // 獲取通知列表
  const fetchNotifications = async (newFilters?: NotificationListParams, page = 1, append = false) => {
    if (newFilters) {
      filters.value = { ...filters.value, ...newFilters }
    }

    if (append) {
      loadingMore.value = true
    } else {
      loading.value = true
      loadFailed.value = false
    }
    error.value = null

    try {
      const response = await notificationApi.list({
        ...filters.value,
        page,
        pageSize: pagination.value.pageSize
      })

      if (response.success && response.data) {
        const data = { ...response.data, items: withoutPendingDeletes(response.data.items) }

        if (append) {
          const existingIds = new Set(notifications.value.map(n => n.id))
          const newNotifications = data.items.filter(n => !existingIds.has(n.id))
          notifications.value = [...notifications.value, ...newNotifications]
        } else {
          notifications.value = data.items
        }

        pagination.value = {
          page: data.page,
          pageSize: data.pageSize,
          total: data.total,
          totalPages: data.totalPages
        }

        frontendLogger.debug(`[NotificationsStore] Loaded ${data.items.length} notifications`)
      } else {
        loadFailed.value = !append
        handleError(response.error, '獲取通知列表失敗')
      }
    } catch (err) {
      loadFailed.value = !append
      handleError(err, '網路錯誤，無法載入通知')
    } finally {
      loading.value = false
      loadingMore.value = false
      refreshing.value = false
    }
  }

  // 刷新通知列表
  const refreshNotifications = async () => {
    frontendLogger.debug('[NotificationsStore] Refreshing notifications')
    refreshing.value = true
    await fetchNotifications(undefined, 1, false)
  }

  // 載入更多
  const loadMoreNotifications = async () => {
    if (!canLoadMore.value) {return}
    const nextPage = pagination.value.page + 1
    frontendLogger.debug(`[NotificationsStore] Loading page ${nextPage}`)
    await fetchNotifications(undefined, nextPage, true)
  }

  // 獲取最近通知
  const fetchRecentNotifications = async (limit = 10) => {
    try {
      const response = await notificationApi.getRecent(limit)
      if (response.success && response.data) {
        recentNotifications.value = withoutPendingDeletes(response.data.notifications)
        frontendLogger.debug(`[NotificationsStore] Loaded ${response.data.count} recent notifications`)
      }
    } catch (err) {
      console.error('[NotificationsStore] Failed to fetch recent notifications:', err)
    }
  }

  // 獲取未讀數量
  const fetchUnreadCount = async () => {
    try {
      const response = await notificationApi.getUnreadCount()
      if (response.success && response.data) {
        unreadCount.value = response.data.count
      }
    } catch (err) {
      console.error('[NotificationsStore] Failed to fetch unread count:', err)
    }
  }

  // 獲取統計資料
  const fetchStats = async () => {
    try {
      const response = await notificationApi.getStats()
      if (response.success && response.data) {
        statsVersion++
        stats.value = response.data
        // Badge counts skip informational types; stats.unread stays the real total
        unreadCount.value = response.data.badgeUnread ?? response.data.unread
      }
    } catch (err) {
      console.error('[NotificationsStore] Failed to fetch stats:', err)
    }
  }

  // 標記為已讀
  // Resolves null when the same write is already in flight, so callers report nothing twice
  const markAsRead = async (id: string): Promise<boolean | null> => {
    if (pendingReads.has(id)) {return null}
    pendingReads.add(id)

    // 樂觀更新
    const readAt = nowISO()
    const unreadCopies = copiesOf(id).filter(n => !n.isRead)
    const target = unreadCopies[0]
    const version = statsVersion
    unreadCopies.forEach(n => Object.assign(n, { isRead: true, readAt }))
    if (target) {
      if (countsInBadge(target)) {unreadCount.value = Math.max(0, unreadCount.value - 1)}
      shiftStats(target, 0, -1)
    }

    const rollback = () => {
      const ours = copiesOf(id).filter(n => n.isRead && n.readAt === readAt)
      ours.forEach(n => Object.assign(n, { isRead: false, readAt: undefined }))
      // A deleted-in-the-meantime notification has no unread count to give back
      if (!target || ours.length === 0) {return}
      if (countsInBadge(target)) {unreadCount.value++}
      if (version === statsVersion) {shiftStats(target, 0, 1)}
    }

    try {
      const response = await notificationApi.markAsRead(id)
      if (!response.success) {
        rollback()
        handleError(response.error, '標記已讀失敗')
        return false
      }
      frontendLogger.debug(`[NotificationsStore] Marked notification ${id} as read`)
      return true
    } catch (err) {
      rollback()
      handleError(err, '標記已讀失敗')
      return false
    } finally {
      pendingReads.delete(id)
    }
  }

  // 批量標記為已讀
  const markAllAsRead = async (type?: NotificationType) => {
    const readAt = nowISO()
    const changed = [...notifications.value, ...recentNotifications.value]
      .filter(n => !n.isRead && (!type || n.type === type))
    changed.forEach(n => Object.assign(n, { isRead: true, readAt }))
    const changedIds = new Set(changed.map(n => n.id))

    // 樂觀更新
    const version = statsVersion
    const before = type ? null : stats.value
    if (before) {
      const clear = <K extends string>(groups: Record<K, { total: number; unread: number }>) =>
        groups && Object.fromEntries(Object.entries<{ total: number; unread: number }>(groups)
          .map(([key, group]) => [key, { ...group, unread: 0 }])) as Record<K, { total: number; unread: number }>
      stats.value = { ...before, unread: 0, badgeUnread: 0, byType: clear(before.byType), byPriority: clear(before.byPriority) }
    }
    const badgeDelta = type
      ? Math.min(unreadCount.value, new Set(changed.filter(countsInBadge).map(n => n.id)).size)
      : unreadCount.value
    unreadCount.value -= badgeDelta

    const rollback = () => {
      for (const id of changedIds) {
        copiesOf(id)
          .filter(n => n.isRead && n.readAt === readAt)
          .forEach(n => Object.assign(n, { isRead: false, readAt: undefined }))
      }
      // Added back, not overwritten: notifications that arrived meanwhile stay counted
      unreadCount.value += badgeDelta
      const current = stats.value
      if (!before || !current || version !== statsVersion) {return}
      const restore = <K extends string>(now: Record<K, { total: number; unread: number }>, old: Record<K, { total: number; unread: number }>) =>
        now && Object.fromEntries(Object.entries<{ total: number; unread: number }>(now)
          .map(([key, group]) => [key, { ...group, unread: group.unread + (old[key as K]?.unread ?? 0) }])) as Record<K, { total: number; unread: number }>
      stats.value = {
        ...current,
        unread: current.unread + before.unread,
        badgeUnread: current.badgeUnread + before.badgeUnread,
        byType: restore(current.byType, before.byType),
        byPriority: restore(current.byPriority, before.byPriority)
      }
    }

    try {
      const response = await notificationApi.markAllAsRead(type)
      if (!response.success) {
        rollback()
        handleError(response.error, '批量標記已讀失敗')
        return false
      }
      // Reconcile the per-type / per-priority unread counts with the server
      void fetchStats()
      frontendLogger.debug(`[NotificationsStore] Marked ${response.data?.updated || 'all'} notifications as read`)
      return true
    } catch (err) {
      rollback()
      handleError(err, '批量標記已讀失敗')
      return false
    }
  }

  // 刪除通知
  const deleteNotification = async (id: string): Promise<boolean | null> => {
    if (pendingDeletes.has(id)) {return null}
    const index = notifications.value.findIndex(n => n.id === id)
    const recentIndex = recentNotifications.value.findIndex(n => n.id === id)
    const listed = notifications.value[index]
    const recent = recentNotifications.value[recentIndex]
    // The dropdown can show a notification that is only in the recent list
    const notification = listed ?? recent
    if (!notification) {return null}
    pendingDeletes.add(id)

    // 樂觀更新
    const wasUnread = !notification.isRead
    const version = statsVersion
    if (listed) {
      notifications.value.splice(index, 1)
      pagination.value.total = Math.max(0, pagination.value.total - 1)
    }
    if (recent) {recentNotifications.value.splice(recentIndex, 1)}
    if (wasUnread && countsInBadge(notification)) {
      unreadCount.value = Math.max(0, unreadCount.value - 1)
    }
    shiftStats(notification, -1, wasUnread ? -1 : 0)

    const rollback = () => {
      const putBack = (list: Notification[], item: Notification, at: number) => {
        if (!list.some(n => n.id === id)) {list.splice(at, 0, item)}
      }
      if (listed) {
        putBack(notifications.value, listed, index)
        pagination.value.total++
      }
      if (recent) {putBack(recentNotifications.value, recent, recentIndex)}
      if (wasUnread && countsInBadge(notification)) {unreadCount.value++}
      if (version === statsVersion) {shiftStats(notification, 1, wasUnread ? 1 : 0)}
    }

    try {
      const response = await notificationApi.delete(id)
      if (!response.success) {
        rollback()
        handleError(response.error, '刪除通知失敗')
        return false
      }
      frontendLogger.debug(`[NotificationsStore] Deleted notification ${id}`)
      return true
    } catch (err) {
      rollback()
      handleError(err, '刪除通知失敗')
      return false
    } finally {
      pendingDeletes.delete(id)
    }
  }

  // 添加新通知 (用於即時推送)
  const addNotification = (notification: Notification) => {
    // 檢查是否已存在
    const exists = notifications.value.some(n => n.id === notification.id)
    if (!exists) {
      notifications.value.unshift(notification)
      recentNotifications.value.unshift(notification)

      // 保持最近通知列表長度
      if (recentNotifications.value.length > 10) {
        recentNotifications.value.pop()
      }

      if (!notification.isRead && !isInformationalNotificationType(notification.type)) {
        unreadCount.value++
      }

      frontendLogger.debug(`[NotificationsStore] New notification received: ${notification.id}`)
    }
  }

  // ==================== Polling ====================

  // 開始輪詢
  const startPolling = (intervalMs = 30000) => {
    if (pollingInterval) {
      stopPolling()
    }

    pollingEnabled.value = true
    frontendLogger.debug(`[NotificationsStore] Starting polling every ${intervalMs}ms`)

    // 立即執行一次
    fetchUnreadCount()
    fetchRecentNotifications()

    // Paused while the tab is hidden; refreshes once when it becomes visible again
    pollingInterval = createVisibleInterval(() => {
      if (pollingEnabled.value) {
        fetchUnreadCount()
        fetchRecentNotifications()
      }
    }, intervalMs)
    pollingInterval.start()
  }

  // 停止輪詢
  const stopPolling = () => {
    if (pollingInterval) {
      pollingInterval.stop()
      pollingInterval = null
    }
    pollingEnabled.value = false
    frontendLogger.debug('[NotificationsStore] Polling stopped')
  }

  // ==================== Filter Actions ====================

  const setTypeFilter = async (type?: NotificationType) => {
    filters.value.type = type
    await fetchNotifications(undefined, 1, false)
  }

  const setPriorityFilter = async (priority?: NotificationPriority) => {
    filters.value.priority = priority
    await fetchNotifications(undefined, 1, false)
  }

  const setReadFilter = async (isRead?: boolean) => {
    filters.value.isRead = isRead
    await fetchNotifications(undefined, 1, false)
  }

  const clearFilters = async () => {
    filters.value = {
      type: undefined,
      priority: undefined,
      isRead: undefined
    }
    await fetchNotifications(undefined, 1, false)
  }

  // ==================== Reset ====================

  const reset = () => {
    stopPolling()
    notifications.value = []
    recentNotifications.value = []
    stats.value = null
    unreadCount.value = 0
    loading.value = false
    refreshing.value = false
    loadingMore.value = false
    error.value = null
    loadFailed.value = false
    pagination.value = {
      page: 1,
      pageSize: 20,
      total: 0,
      totalPages: 0
    }
    filters.value = {
      type: undefined,
      priority: undefined,
      isRead: undefined
    }
  }

  // ==================== Return ====================
  return {
    // State
    notifications,
    recentNotifications,
    stats,
    unreadCount,
    loading,
    refreshing,
    loadingMore,
    error,
    loadFailed,
    pagination,
    filters,
    pollingEnabled,

    // Computed
    unreadNotifications,
    hasUnread,
    groupedByType,
    urgentNotifications,
    canLoadMore,

    // Actions
    fetchNotifications,
    refreshNotifications,
    loadMoreNotifications,
    fetchRecentNotifications,
    fetchUnreadCount,
    fetchStats,
    markAsRead,
    markAllAsRead,
    deleteNotification,
    addNotification,

    // Polling
    startPolling,
    stopPolling,

    // Filters
    setTypeFilter,
    setPriorityFilter,
    setReadFilter,
    clearFilters,

    // Reset
    reset,
    clearError
  }
})

// 類型匯出
export type {
  Notification,
  NotificationStats,
  NotificationType,
  NotificationPriority,
  NotificationListParams
} from '@/api/notifications'
