// Monitoring and Alerting API Handler
// 專案名稱：Multi-Channel Support MVP - WebSocket Real-time System
// 提供監控指標、告警管理和健康檢查 API

import { Hono } from 'hono';
import { HTTP_STATUS } from '@/constants/http-status';
import type { Bindings } from '@/types';
import { getCircuitBreaker } from '@/services/websocket-circuit-breaker';
import { nowMs } from '@/utils/timestamp'

const monitoringHandler = new Hono<{ Bindings: Bindings }>();

// =================== 健康檢查端點 ===================

/**
 * 公開存活檢查（liveness）
 * GET /api/monitoring/health
 * Public endpoint - 不需要認證
 *
 * 這個端點沒有認證，任何人都能反覆呼叫，所以它絕不能觸發 Durable Object 請求：
 * 之前每次呼叫都會對 MessageBroadcaster / 各 ConversationRoom / UserConnection
 * 逐一探測，等於讓外部流量直接轉成 DO 帳單。這裡只回報行程內狀態（circuit breaker）。
 */
monitoringHandler.get('/health', (c) => {
  const circuitBreaker = getCircuitBreaker();
  const breakerState = circuitBreaker.getState();

  return c.json({
    status: breakerState === 'OPEN' ? 'degraded' : 'healthy',
    timestamp: nowMs(),
    components: {
      circuitBreaker: { status: breakerState }
    }
  }, breakerState === 'OPEN' ? 207 : HTTP_STATUS.OK);
});

export default monitoringHandler;
