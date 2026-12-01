// 健康檢查路由器 - 統一健康檢查路由處理器
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Bindings } from '@/types';
import { jwtAuth } from '@/middleware/auth';
import { createHealthCheckHandlerMethods } from './health-main';
import { nowISO } from '@/utils/timestamp'

/** Hono context type used across all health check routes */
type HealthRouteContext = Context<{ Bindings: Bindings }>;

const app = new Hono<{ Bindings: Bindings }>();

// ======================== 公開健康檢查端點 ========================

// 基本健康檢查端點 (無需認證)
app.get('/health', (c) => {
  return c.json({
    status: 'healthy',
    service: 'mcis',
    timestamp: nowISO(),
    version: '1.0.0',
    environment: c.env.ENVIRONMENT || 'development'
  });
});

// ======================== 詳細健康檢查端點 (需要認證) ========================

// 系統完整健康檢查
app.get('/system', jwtAuth, async (c) => {
  const handlers = createHealthCheckHandlerMethods();
  return handlers.getSystemHealth(c as HealthRouteContext);
});

export default app;
