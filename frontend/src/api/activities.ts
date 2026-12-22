// 活動記錄 API 客戶端
import { callApiContract } from './contract-client'
import { authenticatedFetch } from './authenticatedFetch'
import { activityContracts } from '@shared/api-contracts'
import { getBackendUrl } from '@/config/runtime'
import type { ApiResponse, PaginatedResponse } from '@/types'
import type { IrreversibleDetails, MidChange, RestoreDetails } from '@/components/activity/types'
import type { ActivityFilters, ActivityLog, ActivityOverview } from '@shared/api-contracts'

export type { ActivityFilters, ActivityLog, ActivityOverview } from '@shared/api-contracts'

export interface RestoreResult {
  success: boolean
  status: number
  code?: string
  data?: {
    restoredByActivityId?: number
    restoredActivityId?: number
    midChanges?: MidChange[]
    retryAfterMs?: number
  }
  error?: string
}

export function isReversibleDetails(d: unknown): d is RestoreDetails {
  return !!d && typeof d === 'object' && (d as { reversible?: boolean }).reversible === true
}

export function isIrreversibleDetails(d: unknown): d is IrreversibleDetails {
  return !!d && typeof d === 'object' && (d as { reversible?: boolean }).reversible === false
}

// Input validation helper
const validateActivityFilters = (filters: ActivityFilters): ActivityFilters => {
  const validated: ActivityFilters = {}
  
  if (filters.page && filters.page > 0 && filters.page <= 10000) {
    validated.page = Math.floor(filters.page)
  }
  if (filters.pageSize && filters.pageSize > 0 && filters.pageSize <= 100) {
    validated.pageSize = Math.floor(filters.pageSize)
  }
  if (filters.userId && /^[a-zA-Z0-9-_]+$/.test(filters.userId)) {
    validated.userId = filters.userId
  }
  if (filters.action && /^[a-zA-Z_]+$/.test(filters.action)) {
    validated.action = filters.action
  }
  if (filters.resourceType && /^[a-zA-Z_]+$/.test(filters.resourceType)) {
    validated.resourceType = filters.resourceType
  }
  if (filters.startDate && !isNaN(Date.parse(filters.startDate))) {
    validated.startDate = filters.startDate
  }
  if (filters.endDate && !isNaN(Date.parse(filters.endDate))) {
    validated.endDate = filters.endDate
  }
  
  return validated
}

export const activitiesApi = {
  // 獲取活動記錄列表
  list: async (filters: ActivityFilters = {}): Promise<ApiResponse<PaginatedResponse<ActivityLog>>> => {
    const validatedFilters = validateActivityFilters(filters)
    return callApiContract(activityContracts.list, validatedFilters)
  },

  // 獲取活動統計概覽（僅限管理員）
  getOverview: async (days = 7): Promise<ApiResponse<ActivityOverview>> => {
    // Validate days parameter
    const validDays = Math.max(1, Math.min(365, Math.floor(days)))
    
    return callApiContract(activityContracts.getOverview, {
      days: validDays !== 7 ? validDays : undefined
    })
  },

  // 匯出活動記錄
  // truncatedAt: set when the server cap was hit; the number of rows in the file
  export: async (filters: ActivityFilters = {}): Promise<ApiResponse<Blob> & { truncatedAt?: number }> => {
    // Validate and sanitize filters
    const validatedFilters: ActivityFilters = {}
    
    if (filters.userId && /^[a-zA-Z0-9-_]+$/.test(filters.userId)) {
      validatedFilters.userId = filters.userId
    }
    if (filters.action && /^[a-zA-Z_]+$/.test(filters.action)) {
      validatedFilters.action = filters.action
    }
    if (filters.resourceType && /^[a-zA-Z_]+$/.test(filters.resourceType)) {
      validatedFilters.resourceType = filters.resourceType
    }
    if (filters.startDate && !isNaN(Date.parse(filters.startDate))) {
      validatedFilters.startDate = filters.startDate
    }
    if (filters.endDate && !isNaN(Date.parse(filters.endDate))) {
      validatedFilters.endDate = filters.endDate
    }

    const params = new URLSearchParams()
    Object.entries(validatedFilters).forEach(([key, value]) => {
      if (value) { params.append(key, value) }
    })

    const queryString = params.toString()
    
    try {
      // Use apiClient for consistent authentication
      const response = await authenticatedFetch(`${import.meta.env.DEV ? '' : getBackendUrl()}/api/activities/export${queryString ? `?${queryString}` : ''}`, {
        method: 'GET',
        headers: {
          'Accept': 'text/csv'
        }
      })

      if (!response.ok) {
        // Sanitize error messages to prevent information disclosure
        const sanitizedError = response.status === 401 || response.status === 403
          ? '沒有匯出權限，請重新登入後再試'
          : '匯出失敗，請稍後再試'
        return { success: false, error: sanitizedError }
      }

      const blob = await response.blob()
      const truncatedAt = Number(response.headers.get('X-Export-Truncated')) || undefined
      return { success: true, data: blob, truncatedAt }
    } catch {
      return { 
        success: false, 
        error: '匯出失敗，請檢查網路連線' // Generic error message
      }
    }
  },

  restore: async (activityId: number, options: { force?: boolean } = {}): Promise<RestoreResult> => {
    if (!Number.isInteger(activityId) || activityId <= 0) {
      return { success: false, status: 400, error: 'Invalid activity id' }
    }

    try {
      const response = await authenticatedFetch(`${import.meta.env.DEV ? '' : getBackendUrl()}/api/activities/${activityId}/restore`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ force: options.force === true }),
      })

      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>
      const bodyData = body.data as RestoreResult['data'] | undefined
      const fallbackData: RestoreResult['data'] = {
        restoredByActivityId: body.restoredByActivityId as number | undefined,
        retryAfterMs: body.retryAfterMs as number | undefined,
      }
      const hasFallbackData =
        fallbackData.restoredByActivityId !== undefined || fallbackData.retryAfterMs !== undefined

      return {
        success: response.ok,
        status: response.status,
        code: body.code as string | undefined,
        data: bodyData ?? (hasFallbackData ? fallbackData : undefined),
        error: body.error as string | undefined,
      }
    } catch {
      return { success: false, status: 0, error: 'Network error' }
    }
  }
}
