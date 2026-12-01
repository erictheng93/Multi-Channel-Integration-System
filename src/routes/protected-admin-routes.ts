import type { Hono } from 'hono';
import { jwtAuth, requireAdmin } from '@/middleware/auth';
import type { Bindings } from '@/types';
import { createContextLogger } from '@/utils/logger';
import { createMonitoringHandlerMethods } from '@modules/monitoring/handlers/monitoring-dashboard';

const log = createContextLogger('ProtectedAdminRoutes');

export function registerProtectedAdminRoutes(app: Hono<{ Bindings: Bindings }>): void {
  log.info('Registering protected admin routes');

  const monitoringHandlers = createMonitoringHandlerMethods();
  app.get('/api/monitoring/dashboard', jwtAuth, requireAdmin(), monitoringHandlers.getDashboard);
  app.get('/api/monitoring/health/history', jwtAuth, requireAdmin(), monitoringHandlers.getHealthHistory);
  app.get('/api/monitoring/alerts', jwtAuth, requireAdmin(), monitoringHandlers.getAlertHistory);
  app.put('/api/monitoring/config', jwtAuth, requireAdmin(), monitoringHandlers.updateConfig);
  app.post('/api/monitoring/health/check', jwtAuth, requireAdmin(), monitoringHandlers.triggerHealthCheck);
  app.get('/api/monitoring/metrics', jwtAuth, requireAdmin(), monitoringHandlers.getMetrics);
  app.get('/api/monitoring/stats', jwtAuth, requireAdmin(), monitoringHandlers.getStats);
}
