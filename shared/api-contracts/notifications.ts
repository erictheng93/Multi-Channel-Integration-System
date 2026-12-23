import { defineApiContract, pathSegment } from './core'

export type NotificationType =
  | 'new_message'
  | 'conversation_assigned'
  | 'conversation_transferred'
  | 'mention'
  | 'system'
  // 'priority_changed' removed 2026-08-04. Its trigger
  // (triggerPriorityChangedNotification) had zero call sites anywhere in the
  // codebase and production held zero rows of this type, so nothing produced it
  // and nothing consumed it. This is a breaking change to the `byType` shape of
  // GET /api/notifications/stats: the key is gone rather than reporting zero.
  | 'customer_responded'
  | 'task_reminder'
  | 'agent_removed_from_team'
  | 'customer_followed'
  | 'new_conversation'

/**
 * Types that are shown in the notification list and pushed in realtime but never
 * counted toward the unread badge: nobody acts on them, so they only inflated it.
 * Single source for backend counts and the frontend store.
 */
export const INFORMATIONAL_NOTIFICATION_TYPES: readonly NotificationType[] = [
  'customer_followed',
  'new_conversation'
]

export const isInformationalNotificationType = (type: NotificationType): boolean =>
  INFORMATIONAL_NOTIFICATION_TYPES.includes(type)

export type NotificationPriority = 'low' | 'normal' | 'high' | 'urgent'

export interface Notification {
  id: string
  userId: string | number
  type: NotificationType
  title: string
  content: string
  data?: Record<string, unknown>
  priority: NotificationPriority
  isRead: boolean
  readAt?: string
  expiresAt?: string
  createdAt: string
  updatedAt?: string
}

export interface NotificationStats {
  total: number
  /** Every unread notification (matches the isRead filter) */
  unread: number
  /** Unread minus informational types: the number the badge shows */
  badgeUnread: number
  byType: Record<NotificationType, { total: number; unread: number }>
  byPriority: Record<NotificationPriority, { total: number; unread: number }>
  timeRange: {
    today: number
    thisWeek: number
    thisMonth: number
  }
}

export interface NotificationSettings {
  userId: string | number
  emailEnabled: boolean
  pushEnabled: boolean
  soundEnabled: boolean
  mentionEnabled: boolean
  assignmentEnabled: boolean
  messageEnabled: boolean
  systemEnabled: boolean
}

export interface NotificationListParams {
  page?: number
  pageSize?: number
  type?: NotificationType
  priority?: NotificationPriority
  isRead?: boolean
  dateFrom?: string
  dateTo?: string
}

export function buildNotificationQuery(params: NotificationListParams = {}): string {
  const queryParams = new URLSearchParams()

  if (params.page !== undefined) {
    queryParams.append('page', params.page.toString())
  }
  if (params.pageSize !== undefined) {
    queryParams.append('pageSize', params.pageSize.toString())
  }
  if (params.type) {
    queryParams.append('type', params.type)
  }
  if (params.priority) {
    queryParams.append('priority', params.priority)
  }
  if (params.isRead !== undefined) {
    queryParams.append('isRead', params.isRead.toString())
  }
  if (params.dateFrom) {
    queryParams.append('dateFrom', params.dateFrom)
  }
  if (params.dateTo) {
    queryParams.append('dateTo', params.dateTo)
  }

  const query = queryParams.toString()
  return query ? `?${query}` : ''
}

export const notificationContracts = {
  list: defineApiContract<NotificationListParams, void, unknown>({
    method: 'GET',
    path: params => `/notifications${buildNotificationQuery(params)}`
  }),

  markAsRead: defineApiContract<{ id: string }, void, void>({
    method: 'PUT',
    path: ({ id }) => `/notifications/${pathSegment(id)}/read`
  }),

  markAllAsRead: defineApiContract<Record<string, never>, { type?: NotificationType }, { updated: number }>({
    method: 'PUT',
    path: () => '/notifications/mark-all-read'
  }),

  delete: defineApiContract<{ id: string }, void, void>({
    method: 'DELETE',
    path: ({ id }) => `/notifications/${pathSegment(id)}`
  }),

  stats: defineApiContract<Record<string, never>, void, NotificationStats>({
    method: 'GET',
    path: () => '/notifications/stats'
  }),

  unreadCount: defineApiContract<{ type?: NotificationType }, void, { count: number; type: string }>({
    method: 'GET',
    path: ({ type }) => `/notifications/unread-count${type ? `?type=${type}` : ''}`
  }),

  recent: defineApiContract<{ limit: number }, void, { notifications: Notification[]; count: number; limit: number }>({
    method: 'GET',
    path: ({ limit }) => `/notifications/recent?limit=${limit}`
  }),

  settings: defineApiContract<Record<string, never>, void, NotificationSettings>({
    method: 'GET',
    path: () => '/notifications/settings'
  }),

  updateSettings: defineApiContract<
    Record<string, never>,
    Partial<Omit<NotificationSettings, 'userId'>>,
    void
  >({
    method: 'PUT',
    path: () => '/notifications/settings'
  })
} as const
