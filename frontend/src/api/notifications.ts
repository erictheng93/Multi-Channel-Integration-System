// frontend/src/api/notifications.ts
// 通知系統 API 客戶端

import {
  notificationContracts,
  type Notification,
  type NotificationListParams,
  type NotificationSettings,
  type NotificationStats,
  type NotificationType
} from '@shared/api-contracts'
import { callApiContract } from './contract-client'
import type { ApiResponse, PaginatedResponse } from '@/types'

export type {
  Notification,
  NotificationListParams,
  NotificationPriority,
  NotificationSettings,
  NotificationStats,
  NotificationType
} from '@shared/api-contracts'

// ==================== API 客戶端 ====================

export const notificationApi = {
  // 獲取通知列表
  list: async (params: NotificationListParams = {}): Promise<ApiResponse<PaginatedResponse<Notification>>> => {
    return callApiContract(notificationContracts.list, params) as Promise<ApiResponse<PaginatedResponse<Notification>>>
  },

  // 標記通知為已讀
  markAsRead: async (id: string): Promise<ApiResponse<void>> => {
    if (!id?.trim()) {
      return { success: false, error: '通知 ID 不能為空' }
    }
    return callApiContract(notificationContracts.markAsRead, { id })
  },

  // 批量標記為已讀
  markAllAsRead: async (type?: NotificationType): Promise<ApiResponse<{ updated: number }>> => {
    return callApiContract(notificationContracts.markAllAsRead, {}, type ? { type } : {})
  },

  // 刪除通知
  delete: async (id: string): Promise<ApiResponse<void>> => {
    if (!id?.trim()) {
      return { success: false, error: '通知 ID 不能為空' }
    }
    return callApiContract(notificationContracts.delete, { id })
  },

  // 獲取通知統計
  getStats: async (): Promise<ApiResponse<NotificationStats>> => {
    return callApiContract(notificationContracts.stats, {})
  },

  // 獲取未讀數量
  getUnreadCount: async (type?: NotificationType): Promise<ApiResponse<{ count: number; type: string }>> => {
    return callApiContract(notificationContracts.unreadCount, { type })
  },

  // 獲取最近通知
  getRecent: async (limit = 10): Promise<ApiResponse<{
    notifications: Notification[]
    count: number
    limit: number
  }>> => {
    return callApiContract(notificationContracts.recent, { limit })
  },

  // ==================== 設定管理 ====================

  // 獲取通知設定
  getSettings: async (): Promise<ApiResponse<NotificationSettings>> => {
    return callApiContract(notificationContracts.settings, {})
  },

  // 更新通知設定
  updateSettings: async (settings: Partial<Omit<NotificationSettings, 'userId'>>): Promise<ApiResponse<void>> => {
    return callApiContract(notificationContracts.updateSettings, {}, settings)
  }
}
