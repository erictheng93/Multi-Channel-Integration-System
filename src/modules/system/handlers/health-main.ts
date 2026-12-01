// 統一健康檢查處理程序
import type { Context } from 'hono';
import type { Bindings } from '@/types';
import { healthCheckService } from '@/services/health-check-service';
import { DatabaseHealthChecker } from '@/health-checkers/database-checker';
import { CacheHealthChecker } from '@/health-checkers/cache-checker';
import { R2HealthChecker, DurableObjectHealthChecker, QueueHealthChecker } from '@/health-checkers/infrastructure-checkers';
import { runLineWebhookProbe } from '@/services/line-webhook-probe';

import { successResponse, internalErrorResponse, forbiddenResponse } from '@/utils/api-response';
import { getConfigurationStatus } from '@/middleware/configuration-guard';
import { nowISO } from '@/utils/timestamp'
import { createContextLogger } from '@/utils/logger';
import { SchemaIntegrityHealthChecker } from '@/health-checkers/schema-integrity';

const log = createContextLogger('HealthMain');

let initialized = false;

/**
 * 初始化健康檢查器
 */
type HealthEnv = Pick<Bindings, 'DB' | 'CACHE' | 'R2_BUCKET' | 'MESSAGE_BROADCASTER' | 'LINE_MESSAGE_QUEUE'>;

function initializeHealthCheckers(env: HealthEnv) {
  if (initialized) return;

  // 註冊基礎設施檢查器
  healthCheckService.registerChecker(new DatabaseHealthChecker(env.DB));
  healthCheckService.registerChecker(new CacheHealthChecker(env.CACHE));
  healthCheckService.registerChecker(new R2HealthChecker(env.R2_BUCKET));
  healthCheckService.registerChecker(new DurableObjectHealthChecker(env.MESSAGE_BROADCASTER));
  healthCheckService.registerChecker(new QueueHealthChecker(env.LINE_MESSAGE_QUEUE));
  healthCheckService.registerChecker(new SchemaIntegrityHealthChecker(env.DB));

  initialized = true;
}

/**
 * 獲取系統整體健康狀態
 */
export async function getSystemHealth(c: Context<{ Bindings: Bindings }>) {
  try {
    initializeHealthCheckers(c.env);

    const health = await healthCheckService.getSystemHealth();

    // On-demand only: LINE's webhook test hits an external API with its own rate limit
    if (c.req.query('deep') === '1') {
      if (c.get('user')?.role !== 'admin') {
        return forbiddenResponse(c, 'Admin role required for deep health checks');
      }
      health.deep = { lineWebhook: await runLineWebhookProbe(c.env) };
    }

    // 根據健康狀態設置HTTP狀態碼
    const httpStatus = health.overall.status === 'healthy' ? 200 :
                      health.overall.status === 'warning' ? 200 :
                      health.overall.status === 'critical' ? 503 : 500;

    if (health.overall.status === 'healthy') {
      return successResponse(c, health, health.overall.message);
    } else {
      return c.json({
        success: false,
        data: health,
        message: health.overall.message,
        timestamp: nowISO()
      }, httpStatus);
    }

  } catch (error) {
    log.error('System health check failed:', {}, error instanceof Error ? error : new Error(String(error)));
    return internalErrorResponse(c, error instanceof Error ? error.message : 'Internal server error');
  }
}

/**
 * 檢查系統配置狀態
 *
 * 此端點用於檢查關鍵環境變量是否已配置
 * 特別是 FRONTEND_URL 和 BACKEND_URL (CORS 所需)
 *
 * @public 此端點不需要身份驗證，方便部署後檢查配置
 */
export async function getConfigCheck(c: Context<{ Bindings: Bindings }>) {
  try {
    const configStatus = getConfigurationStatus(c.env);

    // 根據配置狀態設置 HTTP 狀態碼
    const httpStatus = (configStatus as { success?: boolean }).success ? 200 : 503;

    // 添加 CORS headers 以便從前端檢查
    const origin = c.req.header('Origin');
    if (origin) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
    }

    return c.json(configStatus, httpStatus);

  } catch (error) {
    log.error('Configuration check failed:', {}, error instanceof Error ? error : new Error(String(error)));
    return internalErrorResponse(c, error instanceof Error ? error.message : 'Internal server error');
  }
}

/**
 * 創建健康檢查方法集合
 */
export function createHealthCheckHandlerMethods() {
  // Checkers are registered lazily by each handler from c.env (they need R2/DO/Queue bindings too)

  return {
    getSystemHealth
  };
}
