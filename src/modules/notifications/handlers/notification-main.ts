// src/modules/notifications/handlers/notification-main.ts
// 統一通知處理器 - 模組化的主要 API 端點

import { Context } from 'hono';
import type { Bindings } from '@/types';
import {
  validationErrorResponse,
  unauthorizedResponse,
  notFoundResponse,
  handleApiError
} from '@/utils/api-response';
import { notificationContracts, type NotificationSettings as SharedNotificationSettings } from '@shared/api-contracts';
import { contractJson } from '@/utils/api-contract-response';

// 導入通知模組服務
import { NotificationService } from '@modules/notifications/services/notification-service';
import { NotificationChannelService } from '@modules/notifications/services/notification-channel-service';
import { NotificationValidator, NotificationValidationError } from '@modules/notifications/utils/notification-validator';
import {
  NotificationQuery,
  NotificationType,
  NotificationPriority
} from '../types';
import { nowISO } from '@/utils/timestamp'

type NotificationSettingsPatch = Partial<Omit<SharedNotificationSettings, 'userId'>>;

function notificationSettingsKey(userId: string | number): string {
  return `notification_settings:${userId}`;
}

function normalizeSettingsUserId(userId: string | number): string | number {
  if (typeof userId === 'number') {
    return userId;
  }

  const parsed = Number(userId);
  return Number.isFinite(parsed) && String(parsed) === userId ? parsed : userId;
}

function defaultNotificationSettings(userId: string | number): SharedNotificationSettings {
  return {
    userId: normalizeSettingsUserId(userId),
    emailEnabled: false,
    pushEnabled: true,
    soundEnabled: true,
    mentionEnabled: true,
    assignmentEnabled: true,
    messageEnabled: true,
    systemEnabled: true
  };
}

function toNotificationSettingsPatch(value: unknown): NotificationSettingsPatch {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const input = value as Record<string, unknown>;
  const patch: NotificationSettingsPatch = {};
  for (const key of [
    'emailEnabled',
    'pushEnabled',
    'soundEnabled',
    'mentionEnabled',
    'assignmentEnabled',
    'messageEnabled',
    'systemEnabled'
  ] as const) {
    if (typeof input[key] === 'boolean') {
      patch[key] = input[key];
    }
  }

  return patch;
}

export class NotificationHandler {
  private notificationService: NotificationService;
  private channelService: NotificationChannelService;
  private validator: NotificationValidator;

  constructor(database: D1Database) {
    this.channelService = new NotificationChannelService();
    this.notificationService = new NotificationService(database, this.channelService);
    this.validator = new NotificationValidator();
  }

  private async loadSettings(
    kvNamespace: KVNamespace,
    userId: string | number
  ): Promise<SharedNotificationSettings> {
    const stored = await kvNamespace.get(notificationSettingsKey(userId));
    if (!stored) {
      return defaultNotificationSettings(userId);
    }

    try {
      const parsed = JSON.parse(stored) as Partial<SharedNotificationSettings>;
      return {
        ...defaultNotificationSettings(userId),
        ...parsed,
        userId: parsed.userId ?? normalizeSettingsUserId(userId)
      };
    } catch {
      return defaultNotificationSettings(userId);
    }
  }

  // 獲取通知列表
  list = async (c: Context<{ Bindings: Bindings }>) => {
    try {
      const payload = c.get('jwtPayload');

      if (!payload?.userId) {
        return unauthorizedResponse(c, 'Authentication required');
      }

      const queryParams = c.req.query();
      const query: NotificationQuery = {
        userId: payload.userId,  // 直接使用，支援字串或數字格式
        type: queryParams.type as NotificationType,
        priority: queryParams.priority as NotificationPriority,
        isRead: queryParams.isRead ? queryParams.isRead === 'true' : undefined,
        dateFrom: queryParams.dateFrom,
        dateTo: queryParams.dateTo,
        page: parseInt(queryParams.page || '1'),
        pageSize: parseInt(queryParams.pageSize || '20')
      };

      // 驗證查詢參數
      this.validator.validateQuery(query);

      // 清理和格式化查詢
      const sanitizedQuery = this.validator.sanitizeQuery(query);

      // 獲取通知列表
      const result = await this.notificationService.getByQuery(sanitizedQuery);

      const limit = result.pagination.pageSize;
      const totalPages = result.pagination.totalPages ?? Math.ceil(result.pagination.total / limit);
      return contractJson(c, notificationContracts.list, {
        success: true,
        data: {
          items: result.notifications,
          page: result.pagination.page,
          pageSize: limit,
          limit,
          total: result.pagination.total,
          totalPages,
          hasNext: result.pagination.page < totalPages,
          hasPrev: result.pagination.page > 1
        },
        message: 'Notifications retrieved successfully',
        timestamp: nowISO()
      });

    } catch (error) {
      if (error instanceof NotificationValidationError) {
        return validationErrorResponse(c, error.errors);
      }
      return handleApiError(error, c);
    }
  };

  // 標記通知為已讀
  markAsRead = async (c: Context<{ Bindings: Bindings }>) => {
    try {
      const payload = c.get('jwtPayload');

      if (!payload?.userId) {
        return unauthorizedResponse(c, 'Authentication required');
      }

      const notificationId = c.req.param('id')!;
      const success = await this.notificationService.markAsRead(notificationId, payload.userId);

      if (!success) {
        return notFoundResponse(c, 'Notification');
      }

      return contractJson(c, notificationContracts.markAsRead, {
        success: true,
        message: 'Notification marked as read',
        timestamp: nowISO()
      });

    } catch (error) {
      return handleApiError(error, c);
    }
  };

  // 批量標記為已讀
  markAllAsRead = async (c: Context<{ Bindings: Bindings }>) => {
    try {
      const payload = c.get('jwtPayload');

      if (!payload?.userId) {
        return unauthorizedResponse(c, 'Authentication required');
      }

      const { type } = await c.req.json<{ type?: NotificationType }>().catch(() => ({ type: undefined }));
      const count = await this.notificationService.markAllAsRead(payload.userId, type);

      return contractJson(c, notificationContracts.markAllAsRead, {
        success: true,
        data: {
          updated: count
        },
        message: `${count} notifications marked as read`,
        timestamp: nowISO()
      });

    } catch (error) {
      return handleApiError(error, c);
    }
  };

  // 刪除通知
  delete = async (c: Context<{ Bindings: Bindings }>) => {
    try {
      const payload = c.get('jwtPayload');

      if (!payload?.userId) {
        return unauthorizedResponse(c, 'Authentication required');
      }

      const notificationId = c.req.param('id')!;
      const success = await this.notificationService.delete(notificationId, payload.userId);

      if (!success) {
        return notFoundResponse(c, 'Notification');
      }

      return contractJson(c, notificationContracts.delete, {
        success: true,
        message: 'Notification deleted successfully',
        timestamp: nowISO()
      });

    } catch (error) {
      return handleApiError(error, c);
    }
  };

  // 獲取通知統計
  getStats = async (c: Context<{ Bindings: Bindings }>) => {
    try {
      const payload = c.get('jwtPayload');

      if (!payload?.userId) {
        return unauthorizedResponse(c, 'Authentication required');
      }

      const stats = await this.notificationService.getStats(payload.userId);

      return contractJson(c, notificationContracts.stats, {
        success: true,
        data: stats,
        message: 'Notification statistics retrieved successfully',
        timestamp: nowISO()
      });

    } catch (error) {
      return handleApiError(error, c);
    }
  };

  // 獲取未讀通知數量
  getUnreadCount = async (c: Context<{ Bindings: Bindings }>) => {
    try {
      const payload = c.get('jwtPayload');

      if (!payload?.userId) {
        return unauthorizedResponse(c, 'Authentication required');
      }

      const { type } = c.req.query();
      const count = await this.notificationService.getUnreadCount(
        payload.userId,
        type as NotificationType
      );

      return contractJson(c, notificationContracts.unreadCount, {
        success: true,
        data: {
          count,
          type: type || 'all'
        },
        message: 'Unread count retrieved successfully',
        timestamp: nowISO()
      });

    } catch (error) {
      return handleApiError(error, c);
    }
  };

  // 獲取最近通知
  getRecent = async (c: Context<{ Bindings: Bindings }>) => {
    try {
      const payload = c.get('jwtPayload');

      if (!payload?.userId) {
        return unauthorizedResponse(c, 'Authentication required');
      }

      const { limit = '10' } = c.req.query();
      const limitNum = Math.min(parseInt(limit), 50); // 最多50個

      const notifications = await this.notificationService.getRecentNotifications(
        payload.userId,
        limitNum
      );

      return contractJson(c, notificationContracts.recent, {
        success: true,
        data: {
          notifications,
          count: notifications.length,
          limit: limitNum
        },
        message: 'Recent notifications retrieved successfully',
        timestamp: nowISO()
      });

    } catch (error) {
      return handleApiError(error, c);
    }
  };

  getSettings = async (c: Context<{ Bindings: Bindings }>) => {
    try {
      const payload = c.get('jwtPayload');

      if (!payload?.userId) {
        return unauthorizedResponse(c, 'Authentication required');
      }

      const settings = await this.loadSettings(c.env.CACHE, payload.userId);

      return contractJson(c, notificationContracts.settings, {
        success: true,
        data: settings,
        message: 'Notification settings retrieved successfully',
        timestamp: nowISO()
      });
    } catch (error) {
      return handleApiError(error, c);
    }
  };

  updateSettings = async (c: Context<{ Bindings: Bindings }>) => {
    try {
      const payload = c.get('jwtPayload');

      if (!payload?.userId) {
        return unauthorizedResponse(c, 'Authentication required');
      }

      const requestBody = await c.req.json().catch(() => ({}));
      const currentSettings = await this.loadSettings(c.env.CACHE, payload.userId);
      const nextSettings = {
        ...currentSettings,
        ...toNotificationSettingsPatch(requestBody),
        userId: currentSettings.userId
      };

      await c.env.CACHE.put(notificationSettingsKey(payload.userId), JSON.stringify(nextSettings));

      return contractJson(c, notificationContracts.updateSettings, {
        success: true,
        message: 'Notification settings updated successfully',
        timestamp: nowISO()
      });
    } catch (error) {
      return handleApiError(error, c);
    }
  };

}

// 工廠函數：創建通知處理器實例
export function createNotificationHandler(database: D1Database) {
  return new NotificationHandler(database);
}

// 匯出處理器方法以用於路由
export function createNotificationHandlerMethods(database: D1Database) {
  const handler = new NotificationHandler(database);

  return {
    list: handler.list,
    markAsRead: handler.markAsRead,
    markAllAsRead: handler.markAllAsRead,
    delete: handler.delete,
    getStats: handler.getStats,
    getUnreadCount: handler.getUnreadCount,
    getRecent: handler.getRecent,
    getSettings: handler.getSettings,
    updateSettings: handler.updateSettings
  };
}
