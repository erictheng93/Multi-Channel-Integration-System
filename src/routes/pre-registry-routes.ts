import type { Hono } from 'hono';
import { isOriginAllowed } from '@/config/cors';
import { inertFileHeaders } from '@/utils/file-url';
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
import { webhookHandler } from '@modules/integrations/handlers/webhook';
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

  app.get('/api/delayed-messages-v2/health', async (c) => {
    return c.json({
      success: true,
      service: 'delayed-message-buffer',
      status: 'healthy',
      features: {
        instantCancel: true,
        preciseScheduling: true,
        durableObjects: true
      },
      timestamp: nowISO()
    });
  });
  log.info('DelayedMessageScheduler public endpoint registered', {
    endpoint: 'GET /api/delayed-messages-v2/health (public, no auth)'
  });

  app.get('/api/system/config-check', jwtAuth, requireAdmin(), getConfigCheck);
  log.info('Configuration check endpoint registered (admin only)', {
    endpoint: 'GET /api/system/config-check (admin auth required)'
  });

  app.get('/api/r2-public/:folder/:filename', async (c) => {
    try {
      const { folder, filename } = c.req.param();
      const objectKey = `${folder}/${filename}`;
      const { verifyFileSignature } = await import('@/utils/file-signed-url');
      const sig = c.req.query('sig');
      const exp = c.req.query('exp');
      const sigValid = await verifyFileSignature(objectKey, sig, exp, c.env.JWT_SECRET, 'r2-public');
      if (!sigValid) {
        return c.json({ error: 'File not found' }, 404);
      }

      const object = await c.env.R2_BUCKET.get(objectKey);
      if (!object) {
        return c.json({ error: 'File not found' }, 404);
      }

      const headers = new Headers();
      const origin = c.req.header('Origin');
      if (origin && isOriginAllowed(origin)) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        headers.set('Access-Control-Allow-Headers', '*');
        headers.set('Access-Control-Expose-Headers', 'ETag, Content-Length, Content-Type');
        headers.set('Access-Control-Max-Age', '3600');
      }

      for (const [k, v] of Object.entries(inertFileHeaders(
        object.httpMetadata?.contentType,
        filename,
        object.httpMetadata?.contentDisposition
      ))) {
        headers.set(k, v);
      }
      headers.set('ETag', object.httpEtag);
      headers.set('Cache-Control', 'public, max-age=31536000');
      headers.set('Content-Length', object.size.toString());

      return new Response(object.body, { headers });
    } catch (error) {
      log.error('R2 proxy error', { error });
      return c.json({ error: 'Failed to fetch file' }, 500);
    }
  });

  app.options('/api/r2-public/:folder/:filename', (c) => {
    const origin = c.req.header('Origin');
    const headers = new Headers();

    if (origin && isOriginAllowed(origin)) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      headers.set('Access-Control-Allow-Headers', '*');
      headers.set('Access-Control-Max-Age', '3600');
    }

    return new Response(null, { status: 204, headers });
  });

  log.info('R2 Public Proxy endpoint registered', {
    endpoints: [
      'GET /api/r2-public/:folder/:filename (public, CORS enabled)',
      'OPTIONS /api/r2-public/:folder/:filename (CORS preflight)'
    ]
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

  app.post('/api/webhook', (c) => webhookHandler.line(c));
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

  app.all('/api/webhooks/facebook', webhookHandler.facebook);
  log.info('Facebook Webhook endpoint PRE-REGISTERED', {
    endpoint: 'GET/POST /api/webhooks/facebook'
  });

  app.route('/api/customer-ws', customerWsHandler);
  app.route('/api/customer-conversations', customerMessagesHandler);
  log.info('Customer Conversation System (Chat-Style) endpoints registered', {
    endpoints: [
      'GET /api/customer-ws (WebSocket upgrade)',
      'GET /api/customer-conversations/:id/messages',
      'POST /api/customer-conversations/:id/messages',
      'POST /api/customer-conversations/:id/upload'
    ]
  });

  app.use('/api/channels', jwtAuth);
  app.use('/api/channels/*', jwtAuth);
  app.route('/api/channels', channelHandler);
  log.info('Channel Integration Management endpoints registered', {
    endpoints: [
      'GET /api/channels',
      'POST /api/channels (Admin only)',
      'GET /api/channels/:id',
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
      'GET  /api/liff/health',
      'GET  /api/liff/config',
      'GET  /api/liff/teams/:teamId',
      'POST /api/liff/assign-team',
      'POST /api/liff/welcome'
    ]
  });
}
