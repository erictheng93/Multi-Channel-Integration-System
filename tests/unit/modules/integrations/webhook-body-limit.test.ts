// Public webhooks stop reading a body once it passes 1 MB, even without a Content-Length.

import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Bindings } from '@/types';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

const { registerPreRegistryRoutes } = await import('@/routes/pre-registry-routes');
const { webhookRouter } = await import('@/modules/integrations/handlers/webhook');

const app = new Hono<{ Bindings: Bindings }>();
registerPreRegistryRoutes(app);
app.route('/api/webhook', webhookRouter);

const env = { SHOPEE_PUSH_PARTNER_KEY: 'k', SHOPEE_PUSH_CALLBACK_URL: 'https://example.test' };

describe.each(['/api/webhook', '/api/webhooks/facebook', '/api/webhook/shopee'])('%s', (path) => {
  it('answers 413 after about 1 MB of a chunked body', async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 64) { controller.close(); return; }
        sent++;
        controller.enqueue(new Uint8Array(64 * 1024));
      }
    });
    const request = new Request(`http://localhost${path}`, { method: 'POST', body, duplex: 'half' } as RequestInit);

    const response = await app.fetch(request, env);

    expect(response.status).toBe(413);
    expect(sent).toBeLessThan(32);
  });
});

it('keeps the exact bytes of an allowed chunked body for LINE signature verification', async () => {
  const bytes = new TextEncoder().encode('{"destination":"U1",  "events":[], "note":"\u4f60\u597d"}');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('line-key'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes))));
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, 7));
      controller.enqueue(bytes.slice(7));
      controller.close();
    }
  });
  const request = new Request('http://localhost/api/webhook', {
    method: 'POST', body, duplex: 'half', headers: { 'X-Line-Signature': signature }
  } as RequestInit);

  const response = await app.fetch(request, { LINE_CHANNEL_SECRET: 'line-key' });

  expect(response.status).toBe(200);
});
