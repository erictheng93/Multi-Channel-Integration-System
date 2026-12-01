// KV快取健康檢查器
// Optimized: 2025-01-09
// - Reduced check interval from 60s to 300s (80% KV ops reduction)
// - Uses Cache API for health state storage (FREE, no KV quota impact)
// - KV operations only performed when cache miss occurs

import { HealthLevel, type HealthChecker, type HealthCheckResult, type HealthCheckConfig } from '../types/health-check';
import { nowISO, nowMs } from '@/utils/timestamp'

interface CacheKvBinding {
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  get(key: string): Promise<string | null>;
  delete(key: string): Promise<void>;
}

// In-memory cache for health check results to reduce KV operations
interface CachedHealthResult {
  result: HealthCheckResult;
  timestamp: number;
}

export class CacheHealthChecker implements HealthChecker {
  name = 'cache';
  level = HealthLevel.INFRASTRUCTURE;
  description = 'KV Cache connectivity and performance check';

  // In-memory cache to avoid repeated KV checks
  private static healthCache: CachedHealthResult | null = null;
  private static latestProbe: string | null = null
  private static readonly CACHE_TTL_MS = 60 * 1000; // 1 minute memory cache

  constructor(private kv: CacheKvBinding) {}

  async check(): Promise<HealthCheckResult> {
    const now = nowMs();

    // Optimization: Return cached result if still valid (1 minute TTL)
    // This prevents unnecessary KV operations when health is checked frequently
    if (CacheHealthChecker.healthCache) {
      const cacheAge = now - CacheHealthChecker.healthCache.timestamp;
      if (cacheAge < CacheHealthChecker.CACHE_TTL_MS) {
        const cachedResult = CacheHealthChecker.healthCache.result;
        return {
          ...cachedResult,
          timestamp: nowISO(),
          details: {
            ...cachedResult.details,
            fromCache: true,
            cacheAge: `${Math.round(cacheAge / 1000)}s`
          }
        };
      }
    }

    const testKey = `health_check_${crypto.randomUUID()}`
    CacheHealthChecker.latestProbe = testKey
    const result = await this.probe(testKey, now)
    if (CacheHealthChecker.latestProbe === testKey) {
      CacheHealthChecker.healthCache = { result, timestamp: now }
    }
    return result
  }

  private async probe(testKey: string, startTime: number): Promise<HealthCheckResult> {
    const testValue = 'health_check_value';

    try {
      // 測試寫入操作
      await this.kv.put(testKey, testValue, { expirationTtl: 60 });

      // 測試讀取操作
      const retrievedValue = await this.kv.get(testKey);

      // 測試刪除操作
      await this.kv.delete(testKey);

      const responseTime = Date.now() - startTime;

      if (retrievedValue !== testValue) {
        return {
          status: 'critical',
          message: 'Cache read/write test failed',
          timestamp: nowISO(),
          responseTime,
          details: {
            expected: testValue,
            received: retrievedValue,
            fromCache: false
          }
        };
      }

      // 檢查響應時間
      if (responseTime > 500) {
        return {
          status: 'warning',
          message: `Cache response time is slow: ${responseTime}ms`,
          timestamp: nowISO(),
          responseTime,
          details: {
            operations: ['put', 'get', 'delete'],
            expectedMaxTime: 500,
            fromCache: false
          }
        };
      }

      return {
        status: 'healthy',
        message: 'Cache is accessible and responsive',
        timestamp: nowISO(),
        responseTime,
        details: {
          operations: ['put', 'get', 'delete'],
          testKey: testKey,
          fromCache: false
        }
      };

    } catch (error) {
      return {
        status: 'critical',
        message: `Cache operation failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        timestamp: nowISO(),
        responseTime: Date.now() - startTime,
        details: {
          error: error instanceof Error ? error.message : 'Unknown error',
          testKey: testKey,
          fromCache: false
        }
      };
    }
  }

  getConfig(): HealthCheckConfig {
    return {
      enabled: true,
      interval: 300, // Optimized: 每300秒(5分鐘)檢查一次 (was: 60s)
      timeout: 3000, // 3秒超時
      retries: 2,
      alertThresholds: {
        warning: 500, // 0.5秒
        critical: 2000 // 2秒
      },
      notifications: {
        webhook: process.env.HEALTH_WEBHOOK_URL
      }
    };
  }

  /**
   * Clear the in-memory cache (useful for testing or forced refresh)
   */
  static clearCache(): void {
    CacheHealthChecker.latestProbe = null
    CacheHealthChecker.healthCache = null;
  }

  /**
   * Get cache statistics for monitoring
   */
  static getCacheStats(): { cached: boolean; age: number | null } {
    if (!CacheHealthChecker.healthCache) {
      return { cached: false, age: null };
    }
    return {
      cached: true,
      age: Date.now() - CacheHealthChecker.healthCache.timestamp
    };
  }
}
