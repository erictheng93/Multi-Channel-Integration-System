// frontend/src/api/base.ts
// 專案名稱：Multi-Channel Support MVP
// 檔案路徑：/frontend/src/api/base.ts
// Created by: API Client Developer

import type { ApiResponse } from '@/types';
import { buildAuthenticatedHeaders, getCsrfTokenFor } from './authenticatedFetch'
import { clearAuthStorageItems, removeStoredAuthItem } from '@/utils/authStorage'


const MAX_READ_RETRIES = 3
const RETRY_DELAY_MS = 1000

type RefreshOutcome = 'cookie-refreshed' | 'unauthorized' | null

const REFRESH_LOCK = 'auth-refresh'
// When any tab last refreshed, so a tab that waited for the lock does not refresh again
const REFRESHED_AT_KEY = 'authRefreshedAt'
const REFRESH_LOCK_TIMEOUT_MS = 15_000

export interface RequestOptions {
  retries?: number;
  isRetry?: boolean;
  redirectOnUnauthorized?: boolean;
  headers?: Record<string, string>;
}

export interface FileDownloadResponse {
  blob: Blob;
  filename: string;
  contentType: string;
}

class ApiClient {
  private baseURL: string;
  private contextTeamId: number | null = null;  //  Phase 1: Multi-team context
  private refreshInFlight: Promise<RefreshOutcome> | null = null
  private isRedirecting = false;
  constructor(baseURL: string) {
    this.baseURL = baseURL;

    if (typeof window !== 'undefined') {
      // Phase 1: Restore team context from localStorage
      const storedTeamId = window.localStorage?.getItem('contextTeamId');
      if (storedTeamId) {
        const parsed = parseInt(storedTeamId, 10);
        if (!isNaN(parsed)) {
          this.contextTeamId = parsed;
        }
      }
    }
  }

  setAuthHeader(_token: string, _refreshToken?: string) {
    // Deprecated for session auth. Kept as a compatibility no-op.
  }

  removeAuthHeader() {
    if (typeof window !== 'undefined') {
      removeStoredAuthItem('refreshToken');
    }
  }

  /**
   * Safely redirect to login page.
   * Guards against multiple concurrent redirects from parallel 401 responses.
   * The isRedirecting flag resets naturally on page reload (full state destruction).
   */
  private redirectToLogin(): void {
    if (this.isRedirecting) {
      return;
    }
    this.isRedirecting = true;
    if (typeof window !== 'undefined') {
      clearAuthStorageItems();
      window.location.href = '/login';
    }
  }

  getCurrentToken(): string | null {
    return null;
  }

  // Phase 1 Optimization: Team context management
  /**
   * Set the current team context for API requests
   * This team ID will be sent as X-Context-Team-ID header
   */
  setContextTeam(teamId: number | null): void {
    this.contextTeamId = teamId;
    if (typeof window !== 'undefined' && window.localStorage) {
      if (teamId !== null) {
        localStorage.setItem('contextTeamId', teamId.toString());
      } else {
        localStorage.removeItem('contextTeamId');
      }
    }
  }

  /**
   * Get the current team context
   */
  getContextTeam(): number | null {
    return this.contextTeamId;
  }

  /**
   * @param redirectOnFailure false when the caller is only probing whether a cookie session exists
   *   (restoring it in a new tab): a rejected refresh then returns null instead of reloading /login,
   *   which on /login itself would loop.
   */
  async refreshAuthToken({ redirectOnFailure = true }: { redirectOnFailure?: boolean } = {}): Promise<string | null> {
    this.refreshInFlight ??= this.refreshAcrossTabs().finally(() => { this.refreshInFlight = null })
    const outcome = await this.refreshInFlight
    if (outcome === 'unauthorized') {
      if (redirectOnFailure) { this.redirectToLogin() }
      return null
    }
    return outcome
  }

  /**
   * The refresh token is single-use and shared by every tab: two at once make the server treat
   * the second as reuse (401, back to /login). The browser frees the lock if a tab dies.
   */
  private async refreshAcrossTabs(): Promise<RefreshOutcome> {
    const locks = globalThis.navigator?.locks
    if (!locks) { return this.requestRefresh() }

    const askedAt = Date.now()
    try {
      return await locks.request(
        REFRESH_LOCK,
        { signal: globalThis.AbortSignal.timeout(REFRESH_LOCK_TIMEOUT_MS) },
        async () => {
          if (Number(localStorage.getItem(REFRESHED_AT_KEY)) >= askedAt) {
            window.dispatchEvent(new CustomEvent('auth:token-refreshed'))
            return 'cookie-refreshed'
          }
          const outcome = await this.requestRefresh()
          if (outcome === 'cookie-refreshed') {
            // Full storage must not reach the catch below: refreshing twice is the reuse we avoid
            try { localStorage.setItem(REFRESHED_AT_KEY, String(Date.now())) } catch { /* other tabs refresh themselves */ }
          }
          return outcome
        }
      )
    } catch {
      // The holder is stuck (e.g. a hung request): do not block this tab on it
      return this.requestRefresh()
    }
  }

  private async requestRefresh(): Promise<RefreshOutcome> {
    try {
      const response = await fetch(`${this.baseURL}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: this.getHeaders('POST'),
        body: JSON.stringify({})
      })
      if (!response.ok) {
        return response.status === 401 || response.status === 403 ? 'unauthorized' : null
      }

      const result = await response.json()
      if (!result.success || !result.data) { return 'unauthorized' }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('auth:token-refreshed'))
      }
      return 'cookie-refreshed'
    } catch {
      // Transport failures and unreadable responses do not invalidate the session.
      return null
    }
  }

  private getHeaders(method: string = 'GET'): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    // Phase 1 Optimization: Include team context header
    if (this.contextTeamId !== null) {
      headers['X-Context-Team-ID'] = this.contextTeamId.toString();
    }

    const csrfToken = getCsrfTokenFor(method)
    if (csrfToken) {
      headers['X-CSRF-Token'] = csrfToken
    }

    return headers;
  }

  private async delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async request<T>(
    method: string,
    endpoint: string,
    data?: unknown,
    options: RequestOptions = {}
  ): Promise<ApiResponse<T>> {
    const { retries = 0, isRetry = false, redirectOnUnauthorized = true } = options;
    // Only reads are resent automatically. A write that hit a 5xx or a dropped connection may
    // already have been applied, so resending it could do it twice; its caller reports the failure.
    const canRetry = (method.toUpperCase() === 'GET' || method.toUpperCase() === 'HEAD')
      && retries < MAX_READ_RETRIES;

    if (import.meta.env.DEV) {
      frontendLogger.debug(`API Request: ${method} ${this.baseURL}${endpoint}`);
      frontendLogger.debug('Request data:', data);
    }

    try {
      const requestHeaders = {
        ...this.getHeaders(method),
        ...options.headers
      };

      const response = await fetch(`${this.baseURL}${endpoint}`, {
        method,
        credentials: 'include',
        headers: requestHeaders,
        body: data ? JSON.stringify(data) : undefined
      });

      if (import.meta.env.DEV) {
        frontendLogger.debug(`Response status: ${response.status} ${response.statusText}`);
      }

      let result;
      try {
        result = await response.json();
      } catch {
        // Handle non-JSON responses
        result = { error: '服務器響應格式錯誤' };
      }

      if (!response.ok) {
        // Handle 401 Unauthorized with token refresh
        if (response.status === 401 && redirectOnUnauthorized) {
          if (!isRetry) {
            const newToken = await this.refreshAuthToken();
            if (newToken) {
              // Retry the request with the refreshed session.
              return this.request<T>(method, endpoint, data, { ...options, isRetry: true });
            }
            // Refresh failed. refreshAuthToken() already redirected to /login
            // IF this was a genuine auth failure (401/403). For transient
            // failures (5xx/429/network) it deliberately did NOT redirect, so
            // we preserve the session and just return the error below.
          } else {
            // Already retried with a freshly refreshed session and STILL 401
            // — this is a genuine auth failure, force re-login.
            this.redirectToLogin();
          }
        }

        // Check if we should retry for server errors
        const shouldRetry = canRetry && response.status >= 500 && response.status < 600;

        if (shouldRetry) {
          await this.delay(RETRY_DELAY_MS * Math.pow(2, retries)); // Exponential backoff
          return this.request<T>(method, endpoint, data, { ...options, retries: retries + 1 });
        }

        const errorMessage = result.error || result.message || this.getErrorMessage(response.status);
        return {
          success: false,
          error: errorMessage,
          ...(result.data !== undefined ? { data: result.data } : {}),
          ...(typeof result.code === 'string' ? { code: result.code } : {}),
          status: response.status
        };
      }

      // 成功的請求 - 會話延長現在由 composables 層處理，避免循環依賴

      return result;
    } catch {
      // Network or other errors
      const shouldRetry = canRetry;

      if (shouldRetry) {
        await this.delay(RETRY_DELAY_MS * Math.pow(2, retries));
        return this.request<T>(method, endpoint, data, { ...options, retries: retries + 1 });
      }

      return {
        success: false,
        error: '網路連接錯誤，請檢查您的網路連接',
        status: 0
      };
    }
  }

  private getErrorMessage(status: number): string {
    switch (status) {
      case 400:
        return '請求參數錯誤';
      case 401:
        return '認證失敗，請重新登入';
      case 403:
        return '權限不足';
      case 404:
        return '請求的資源不存在';
      case 429:
        return '請求過於頻繁，請稍後再試';
      case 500:
        return '服務器內部錯誤';
      case 502:
        return '服務器網關錯誤';
      case 503:
        return '服務暫時不可用';
      case 504:
        return '服務器響應超時';
      default:
        return '請求失敗';
    }
  }

  get<T>(endpoint: string, options?: RequestOptions) {
    return this.request<T>('GET', endpoint, undefined, options);
  }

  post<T>(endpoint: string, data?: unknown, options?: RequestOptions) {
    return this.request<T>('POST', endpoint, data, options);
  }

  put<T>(endpoint: string, data?: unknown, options?: RequestOptions) {
    return this.request<T>('PUT', endpoint, data, options);
  }

  patch<T>(endpoint: string, data?: unknown, options?: RequestOptions) {
    return this.request<T>('PATCH', endpoint, data, options);
  }

  delete<T>(endpoint: string, options?: RequestOptions) {
    return this.request<T>('DELETE', endpoint, undefined, options);
  }

  async downloadFile(
    endpoint: string,
    options: { isRetry?: boolean } = {}
  ): Promise<FileDownloadResponse> {
    const { isRetry = false } = options;

    const response = await fetch(`${this.baseURL}${endpoint}`, {
      method: 'GET',
      credentials: 'include',
      headers: this.getHeaders('GET')
    });

    if (response.status === 401 && !isRetry) {
      const newToken = await this.refreshAuthToken();
      if (newToken) {
        return this.downloadFile(endpoint, { isRetry: true });
      }
    }

    // Only redirect after a retried-still-401 (genuine). A transient refresh
    // failure leaves the session intact; refreshAuthToken() owns the genuine
    // auth-failure redirect.
    if (response.status === 401 && isRetry) {
      this.redirectToLogin();
    }

    if (!response.ok) {
      let errorMessage = this.getErrorMessage(response.status);
      try {
        const errorBody = await response.json();
        errorMessage = errorBody.error || errorBody.message || errorMessage;
      } catch {
        // File endpoints may return non-JSON errors.
      }
      throw new Error(errorMessage);
    }

    return {
      blob: await response.blob(),
      filename: this.getFilenameFromContentDisposition(response.headers.get('Content-Disposition')) || 'download',
      contentType: response.headers.get('Content-Type') || 'application/octet-stream'
    };
  }

  private getFilenameFromContentDisposition(header: string | null): string | null {
    if (!header) {
      return null;
    }

    const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match?.[1]) {
      return decodeURIComponent(utf8Match[1].trim());
    }

    const asciiMatch = header.match(/filename="?([^";]+)"?/i);
    return asciiMatch?.[1]?.trim() || null;
  }

  // 專門處理檔案上傳的方法
  async uploadFile<T>(
    endpoint: string,
    formData: globalThis.FormData,
    options: { isRetry?: boolean } = {}
  ): Promise<ApiResponse<T>> {
    const { isRetry = false } = options;

    try {
      const headers = buildAuthenticatedHeaders('POST');

      // Phase 1 Optimization: Include team context header
      if (this.contextTeamId !== null) {
        headers.set('X-Context-Team-ID', this.contextTeamId.toString());
      }

      // 不設定 Content-Type，讓瀏覽器自動設定 multipart/form-data 邊界
      const response = await fetch(`${this.baseURL}${endpoint}`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: formData
      });

      let result;
      try {
        result = await response.json();
      } catch {
        result = { error: '服務器響應格式錯誤' };
      }

      if (!response.ok) {
        // Handle 401 Unauthorized with token refresh (same pattern as request())
        if (response.status === 401 && !isRetry) {
          const newToken = await this.refreshAuthToken();
          if (newToken) {
            return this.uploadFile<T>(endpoint, formData, { isRetry: true });
          }
        }

        // Only redirect after a retried-still-401 (genuine). Transient refresh
        // failures preserve the session; refreshAuthToken() owns the genuine
        // auth-failure redirect.
        if (response.status === 401 && isRetry) {
          this.redirectToLogin();
        }

        const errorMessage = result.error || result.message || this.getErrorMessage(response.status);
        return {
          success: false,
          error: errorMessage,
          status: response.status
        };
      }

      return result;
    } catch {
      return {
        success: false,
        error: '檔案上傳過程中發生網路錯誤',
        status: 0
      };
    }
  }
}

// ============================================================================
// Layer 3: 使用運行時配置層
// ============================================================================
import { getBackendUrl } from '@/config/runtime';
import { createLogger } from '@/utils/logger'

const frontendLogger = createLogger('base')

// 建立 API 客戶端實例
// 開發環境使用相對路徑，讓 Vite proxy 處理 CORS
// 生產環境使用完整 URL 直連後端
const apiBaseUrl = import.meta.env.DEV
  ? '/api'  // 開發環境: 走 Vite proxy (vite.config.ts 中配置)
  : `${getBackendUrl()}/api`;  // 生產環境: 直連後端

export const apiClient = new ApiClient(apiBaseUrl);
