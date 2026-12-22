import type { Hono } from 'hono';
import { nowISO } from '@/utils/timestamp';
import { jwtAuth, requireAdmin } from '@/middleware/auth';
import type { Bindings } from '@/types';
import { createContextLogger } from '@/utils/logger';
import websocketHealthApp from '@modules/websocket/handlers/websocket-health';
import websocketMainHandler from '@modules/websocket/handlers/websocket-main';
import teamPresenceHandler from '@modules/websocket/handlers/team-presence';
import { getConfigCheck } from '@modules/system/handlers/health-main';
import monitoringMainHandler from '@modules/monitoring/handlers/monitoring-main';
import fileProxyHandler from '@modules/file-management/handlers/file-proxy';
import adminMigrationsHandler from '@modules/system/handlers/admin-migrations';
import { webhookBodyLimit, webhookHandler } from '@modules/integrations/handlers/webhook';
import { customerMessagesHandler, customerWsHandler } from '@modules/customer-conversations/handlers';
import channelHandler from '@modules/integrations/handlers/channel-handler';
import liffHandler from '@modules/liff/handlers/liff';

const log = createContextLogger('PreRegistryRoutes');

export function registerPreRegistryRoutes(app: Hono<{ Bindings: Bindings }>): void {
  // Protect sensitive WebSocket endpoints (/health, /readiness, /liveness are cheap and public; /metrics and /health-detail are admin only)
  app.use('/api/websocket/metrics', jwtAuth, requireAdmin());
  app.use('/api/websocket/metrics/history', jwtAuth, requireAdmin());
  app.use('/api/websocket/health-detail', jwtAuth, requireAdmin());
  app.use('/api/websocket/migration-status', jwtAuth);

  app.route('/api/websocket', websocketHealthApp);
  log.info('Public WebSocket health endpoints registered', {
    endpoints: [
      'GET /api/websocket/health',
      'GET /api/websocket/migration-status (auth)',
      'GET /api/websocket/readiness',
      'GET /api/websocket/liveness'
    ]
  });

  // GET /api/team/presence (jwtAuth inside the handler; /api/team is not part of the unified registry)
  app.route('/api/team', teamPresenceHandler);

  app.route('/api/websocket', websocketMainHandler);
  log.info('WebSocket connection endpoints registered', {
    endpoints: [
      'GET /api/websocket/connect (with websocketAuth)'
    ]
  });

  app.get('/api/system/config-check', jwtAuth, requireAdmin(), getConfigCheck);
  log.info('Configuration check endpoint registered (admin only)', {
    endpoint: 'GET /api/system/config-check (admin auth required)'
  });

  app.route('/api/monitoring', monitoringMainHandler);
  log.info('Monitoring & Alerting API registered', {
    endpoints: [
      'GET /api/monitoring/health (public, liveness only - no Durable Object calls)'
    ]
  });

  app.route('/api/files', fileProxyHandler);
  log.info('File proxy endpoints PRE-REGISTERED (public access)', {
    endpoints: [
      'GET /api/files/public/* (R2 path proxy)',
      'GET /api/files/download/:attachmentId (attachment ID proxy)'
    ]
  });

  app.route('/api/admin/migrations', adminMigrationsHandler);
  log.info('Admin migration endpoints PRE-REGISTERED (admin only)', {
    endpoints: [
      'POST /api/admin/migrations/backfill-legacy-filenames (dryRun, limit, cursor)'
    ]
  });

  app.post('/api/webhook', webhookBodyLimit, (c) => webhookHandler.line(c));
  app.get('/api/webhook', (c) => {
    return c.json({
      success: true,
      message: 'LINE Webhook endpoint is ready',
      timestamp: nowISO(),
      endpoint: '/api/webhook',
      method: 'POST'
    });
  });
  log.info('LINE Webhook endpoint PRE-REGISTERED', {
    endpoint: 'POST /api/webhook'
  });

  app.all('/api/webhooks/facebook', webhookBodyLimit, webhookHandler.facebook);
  log.info('Facebook Webhook endpoint PRE-REGISTERED', {
    endpoint: 'GET/POST /api/webhooks/facebook'
  });

  app.route('/api/customer-ws', customerWsHandler);
  app.route('/api/customer-conversations', customerMessagesHandler);
  log.info('Customer Conversation System (Chat-Style) endpoints registered', {
    endpoints: [
      'GET /api/customer-ws (WebSocket upgrade)',
      'GET /api/customer-conversations/:id/messages',
      'POST /api/customer-conversations/:id/messages'
    ]
  });

  app.use('/api/channels', jwtAuth);
  app.use('/api/channels/*', jwtAuth);
  app.route('/api/channels', channelHandler);
  log.info('Channel Integration Management endpoints registered', {
    endpoints: [
      'GET /api/channels',
      'POST /api/channels (Admin only)',
      'PUT /api/channels/:id (Admin only)',
      'DELETE /api/channels/:id (Admin only)',
      'POST /api/channels/:id/verify',
      'GET /api/channels/:id/stats',
      'GET /api/channels/:id/health'
    ]
  });

  app.route('/api/liff', liffHandler);
  log.info('LIFF endpoints registered (public)', {
    endpoints: [
      'GET  /api/liff/config',
      'GET  /api/liff/teams/:teamId',
      'POST /api/liff/assign-team',
      'POST /api/liff/welcome'
    ]
  });
}
