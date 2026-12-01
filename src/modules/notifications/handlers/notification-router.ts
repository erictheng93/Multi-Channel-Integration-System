// Notification Router - 統一通知路由處理器
// 將模組化的 NotificationHandler 封裝為 Hono app 實例

import { Hono } from 'hono';
import type { Bindings } from '@/types';
import { jwtAuth } from '@/middleware/auth';
import { createNotificationHandlerMethods } from '@modules/notifications/handlers/notification-main';
import { nowISO } from '@/utils/timestamp'


const app = new Hono<{ Bindings: Bindings }>();

// 健康檢查端點 (無需認證)
app.get('/health', (c) => {
  return c.json({
    status: 'healthy',
    module: 'notifications',
    timestamp: nowISO(),
    version: '1.0.0'
  });
});

// ==================== ROUTE REGISTRATION (Proper Priority Order) ====================
// Routes MUST be registered in this order to avoid conflicts:
// 1. SPECIFIC: /stats, /unread-count, /recent, /mark-all-read, /settings
// 3. MULTI-SEGMENT: /:id/read
// 4. SINGLE PARAMETERIZED: /:id (DELETE)
// 5. WILDCARD: / (GET) - MUST BE LAST!

// ==================== Priority 1: SPECIFIC routes ====================

// 獲取通知統計
app.get('/stats', jwtAuth, async (c) => {
  const handlers = createNotificationHandlerMethods(c.env.DB);
  return handlers.getStats(c);
});

// 獲取未讀數量
app.get('/unread-count', jwtAuth, async (c) => {
  const handlers = createNotificationHandlerMethods(c.env.DB);
  return handlers.getUnreadCount(c);
});

// 獲取最近通知
app.get('/recent', jwtAuth, async (c) => {
  const handlers = createNotificationHandlerMethods(c.env.DB);
  return handlers.getRecent(c);
});

// 批量標記已讀
app.put('/mark-all-read', jwtAuth, async (c) => {
  const handlers = createNotificationHandlerMethods(c.env.DB);
  return handlers.markAllAsRead(c);
});

// 通知設定
app.get('/settings', jwtAuth, async (c) => {
  const handlers = createNotificationHandlerMethods(c.env.DB);
  return handlers.getSettings(c);
});

app.put('/settings', jwtAuth, async (c) => {
  const handlers = createNotificationHandlerMethods(c.env.DB);
  return handlers.updateSettings(c);
});

// ==================== Priority 3: MULTI-SEGMENT routes (/:id/xxx) ====================

// 標記為已讀
app.put('/:id/read', jwtAuth, async (c) => {
  const handlers = createNotificationHandlerMethods(c.env.DB);
  return handlers.markAsRead(c);
});

// ==================== Priority 4: SINGLE PARAMETERIZED routes ====================

// 刪除通知
app.delete('/:id', jwtAuth, async (c) => {
  const handlers = createNotificationHandlerMethods(c.env.DB);
  return handlers.delete(c);
});

// ==================== Priority 5: WILDCARD routes (MUST BE LAST!) ====================

// 獲取通知列表
app.get('/', jwtAuth, async (c) => {
  const handlers = createNotificationHandlerMethods(c.env.DB);
  return handlers.list(c);
});

export default app;
