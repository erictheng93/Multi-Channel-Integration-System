// 系統管理 API 客戶端
import { authenticatedFetch } from './authenticatedFetch'
import { systemContracts } from '@shared/api-contracts'
import { callApiContract } from './contract-client'
import type { ApiResponse } from '@/types'

interface SystemSettings {
  general?: {
    systemName: string;
    contactEmail: string;
    timezone: string;
    language: string;
  };
  integrations?: {
    line?: {
      channelId?: string;
      channelSecret?: string;
      accessToken?: string;
      status: 'connected' | 'disconnected' | 'error';
    };
    facebook?: {
      appId?: string;
      appSecret?: string;
      pageId?: string;
      pageToken?: string;
      status: 'connected' | 'disconnected' | 'error';
    };
  };
  advanced?: {
    messageQueueSize: number;
    messageTimeout: number;
    cacheExpiry: number;
    sessionExpiry: number;
    enableRateLimit: boolean;
    enableLogging: boolean;
    enableMetrics: boolean;
    recallWindowSeconds: number;
  };
}

// 用於部分更新的介面
interface SystemSettingsUpdate {
  general?: Partial<SystemSettings['general']>;
  integrations?: {
    line?: Partial<{
      channelId?: string;
      channelSecret?: string;
      accessToken?: string;
      status: 'connected' | 'disconnected' | 'error';
    }>;
    facebook?: Partial<{
      appId?: string;
      appSecret?: string;
      pageId?: string;
      pageToken?: string;
      status: 'connected' | 'disconnected' | 'error';
    }>;
  };
  advanced?: Partial<SystemSettings['advanced']>;
}

export const systemApi = {
  // 獲取系統設定
  getSettings: async (): Promise<ApiResponse<SystemSettings>> => {
    return callApiContract(systemContracts.settings, {}) as Promise<ApiResponse<SystemSettings>>
  },

  // 更新系統設定
  updateSettings: async (settings: SystemSettingsUpdate): Promise<ApiResponse<void>> => {
    return callApiContract(systemContracts.updateSettings, {}, settings)
  },

  // 完整健康檢查 (使用統一健康檢查系統)
  // Uses raw fetch: backend returns 503 when components are critical, but the response body
  // still contains valid health data. apiClient would retry on 5xx and discard the data.
  healthCheck: async (deep = false): Promise<{
    success: boolean;
    data?: {
      overall: { status: string; message: string; timestamp: string };
      components: Array<{
        component: string;
        version: string;
        status: { status: string; message: string; timestamp: string; responseTime?: number; details?: Record<string, unknown> };
        lastCheck: string;
        checkInterval: number;
      }>;
      infrastructure: Record<string, { status: string; message: string; timestamp: string; responseTime?: number }>;
      performance: { apiResponseTime?: number; databaseQueryTime?: number; cacheHitRate?: number };
      /** Present only for ?deep=1 (admin): on-demand LINE webhook test */
      deep?: {
        lineWebhook: {
          status: 'success' | 'failure' | 'skipped';
          statusCode?: number;
          reason?: string;
          detail?: string;
          latencyMs?: number;
          testedAt: string;
          message: string;
        };
      };
    };
    message?: string;
  }> => {
    try {
      const { getBackendUrl } = await import('@/config/runtime')
      const baseUrl = import.meta.env.DEV ? '/api' : `${getBackendUrl()}/api`
      const response = await authenticatedFetch(`${baseUrl}/health/system${deep ? '?deep=1' : ''}`, {
        headers: {
          'Content-Type': 'application/json'
        }
      })
      const json = await response.json()
      return { success: true, data: json.data, message: json.message }
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : '健康檢查失敗' }
    }
  },

  // 系統統計
  getStats: async (period?: '1h' | '24h' | '7d' | '30d'): Promise<ApiResponse<{
    period: string;
    stats: {
      requests: number;
      errors: number;
      averageResponseTime: number;
      activeUsers: number;
      conversations: {
        total: number;
        new: number;
        closed: number;
      };
      messages: {
        total: number;
        sent: number;
        received: number;
      };
    };
    timeline: Array<{
      timestamp: Date | string;
      requests: number;
      errors: number;
      responseTime: number;
    }>;
  }>> => {
    return callApiContract(systemContracts.stats, { period }) as Promise<ApiResponse<{
      period: string;
      stats: {
        requests: number;
        errors: number;
        averageResponseTime: number;
        activeUsers: number;
        conversations: {
          total: number;
          new: number;
          closed: number;
        };
        messages: {
          total: number;
          sent: number;
          received: number;
        };
      };
      timeline: Array<{
        timestamp: Date | string;
        requests: number;
        errors: number;
        responseTime: number;
      }>;
    }>>
  },

  // 獲取 Dashboard 統計數據
  getDashboardStats: async (): Promise<ApiResponse<{
    totalMessages: number;
    totalCustomers: number;
    totalConversations: number;
    todayMessages: number;
    onlineAgents: number;
    responseTime: string;
    satisfactionRate: number;
    resolvedToday: number;
    timestamp: string;
  }>> => {
    return callApiContract(systemContracts.dashboardStats, {}) as Promise<ApiResponse<{
      totalMessages: number;
      totalCustomers: number;
      totalConversations: number;
      todayMessages: number;
      onlineAgents: number;
      responseTime: string;
      satisfactionRate: number;
      resolvedToday: number;
      timestamp: string;
    }>>
  }
}
