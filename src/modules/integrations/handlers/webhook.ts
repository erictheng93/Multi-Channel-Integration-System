// worker/src/handlers/webhook.ts
// 專案名稱：Multi-Channel Support MVP
// 檔案路徑：/src/handlers/webhook.ts
// Created by: Webhook Handler Developer
//
// Phase 4 Refactoring: Thin facade (~230 lines) delegating to:
// - line-event-processor.ts (processLineMessage, processLineFollowEvent, processLineUnfollowEvent)
// - facebook-event-processor.ts (processFacebookMessage)
// - ../services/webhook-customer-service.ts (shared customer lookup/creation)
// - ../services/webhook-conversation-service.ts (shared conversation find/create/update)
// - ../services/webhook-media-service.ts (LINE/Facebook media download & R2 upload)

import { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type {
  Bindings,
  LineWebhookBody,
  FacebookWebhookBody,
} from '@/types';
import {
  successResponse,
  errorResponse,
  unauthorizedResponse,
  handleApiError
} from '@/utils/api-response';
import { createContextLogger } from '@/utils/logger';

import { alertWebhookFailure, recordWebhookSignatureFailure } from '@/utils/webhook-alert';
import { safeErrorMessage } from '@/utils/safe-error-message';

// Context logger for webhook handler
const log = createContextLogger('Webhook');

// P2-1: Import shared webhook services
import {
  verifyWebhookSignature,
} from '@/services/webhook-signature-service';
import {
  validateLineWebhook as validateLinePayload,
  validatePayloadSize,
  isFacebookWebhookBody
} from '@/services/webhook-validation';

// Phase 4: Import event processors
import {
  processLineMessage,
  processLineFollowEvent,
  processLineUnfollowEvent
} from './line-event-processor';
import { processFacebookMessage } from './facebook-event-processor';
import { verifyShopeePush } from '../services/shopee/shopee-push-signature';

/** Callback to defer a promise via executionCtx.waitUntil */
export type DeferFn = (promise: Promise<unknown>) => void;

// Re-export for backward compatibility (these were previously `export async function` in this file)
export { processLineMessage, processLineFollowEvent, processLineUnfollowEvent };

/**
 * Public webhook routes: reject an oversized body while it streams in, before it is
 * buffered whole. The handlers still read the exact raw bytes for signature checks.
 */
export const webhookBodyLimit = bodyLimit({
  maxSize: 1024 * 1024,
  onError: (c) => errorResponse(c, 'Payload too large', 413)
});

export const webhookHandler = {
  // 處理 Line Webhook
  async line(c: Context<{ Bindings: Bindings }>) {
    log.info('Request received', { timestamp: nowISO() });

    try {
      // Verify signature
      const signature = c.req.header('X-Line-Signature');
      const body = await c.req.text();

      log.debug('Headers', {
        signaturePresent: !!signature,
        contentType: c.req.header('Content-Type'),
        contentLength: body.length
      });

      // P2-1: 使用共享服務驗證 payload 大小
      const sizeValidation = validatePayloadSize(body, 1024 * 1024); // 1MB limit
      if (!sizeValidation.valid) {
        log.error('LINE Webhook: Payload too large', { size: sizeValidation.size });
        return errorResponse(c, 'Payload too large', 413);
      }

      // P2-1: 使用共享簽名驗證服務
      // P2-6: Use Array.from for better TypeScript compatibility
      const headers = Object.fromEntries(
        Array.from(c.req.raw.headers as unknown as Iterable<[string, string]>).map(([k, v]) => [k.toLowerCase(), v])
      );

      const signatureResult = await verifyWebhookSignature(
        'line',
        body,
        headers,
        c.env.LINE_CHANNEL_SECRET
      );

      if (!signatureResult.valid) {
        log.error('LINE Webhook: Signature verification failed', { error: signatureResult.error });
        c.executionCtx.waitUntil(recordWebhookSignatureFailure(c.env, 'line', signatureResult.error || 'Invalid signature'));
        return unauthorizedResponse(c, signatureResult.error || 'Invalid signature');
      }

      log.info('Signature verified successfully');

      let data: LineWebhookBody;
      try {
        data = JSON.parse(body) as LineWebhookBody;
      } catch (parseError) {
        return errorResponse(c, 'Invalid JSON payload');
      }

      // P2-1: 使用共享驗證服務
      const validationResult = validateLinePayload(data);
      if (!validationResult.valid) {
        log.error('LINE Webhook: Invalid webhook payload', { errors: validationResult.errors });
        return errorResponse(c, validationResult.errors.join(', ') || 'Invalid webhook payload');
      }

      log.info('Processing events', {
        destination: data.destination,
        eventCount: data.events.length,
        firstEventType: data.events[0]?.type
      });

      // Issue #43: ack fast, process in the queue consumer. Processing inline took
      // ~1.8s, LINE's client disconnected first, and the canceled request dropped
      // the deferred WebSocket broadcast. The queue also gives retries + DLQ.
      const handledEvents = data.events.filter(
        (event) => (event.type === 'message' && event.message) || event.type === 'follow' || event.type === 'unfollow'
      );

      if (handledEvents.length > 0) {
        try {
          await c.env.LINE_MESSAGE_QUEUE.sendBatch(
            handledEvents.map((event) => ({
              body: { type: 'line_webhook_event' as const, event, enqueuedAt: Date.now() }
            }))
          );
        } catch (queueError) {
          const message = queueError instanceof Error ? queueError.message : String(queueError);
          log.error('LINE Webhook: Failed to enqueue events', { eventCount: handledEvents.length, error: message });

          c.executionCtx.waitUntil(
            alertWebhookFailure(c.env, {
              platform: 'line',
              failedEvents: handledEvents.length,
              totalEvents: data.events.length,
              lastError: message,
            })
          );

          // Not acked yet, so a 500 still makes LINE redeliver (dedup via platformMessageId)
          return errorResponse(c, `Failed to enqueue ${handledEvents.length} events`, 500);
        }
      }

      log.info('Events enqueued', { enqueued: handledEvents.length, total: data.events.length });
      return successResponse(c, null, 'LINE webhook accepted');
    } catch (error) {
      return handleApiError(error, c);
    }
  },

  // 處理 Facebook Webhook
  async facebook(c: Context<{ Bindings: Bindings }>) {
    try {
      // Facebook webhook 驗證
      const mode = c.req.query('hub.mode');
      const token = c.req.query('hub.verify_token');
      const challenge = c.req.query('hub.challenge');

      // An unset FB_VERIFY_TOKEN must not match an absent or empty query token (undefined === undefined)
      const expectedToken = c.env.FB_VERIFY_TOKEN;
      if (mode === 'subscribe' && expectedToken && token && token === expectedToken) {
        return c.text(challenge || '');
      }

      // 檢查 Content-Length header 來限制 payload 大小
      const contentLength = c.req.header('content-length');
      if (contentLength && parseInt(contentLength) > 1024 * 1024) {
        return errorResponse(c, 'Payload too large', 413);
      }

      // P2-1 (F1 fix): Read raw body for HMAC verification BEFORE JSON.parse.
      // The signature is computed over the exact byte sequence Facebook sent,
      // so we must verify against the raw string, not the re-stringified object.
      const rawBody = await c.req.text();

      const fbHeaders = Object.fromEntries(
        Array.from(c.req.raw.headers as unknown as Iterable<[string, string]>)
          .map(([k, v]) => [k.toLowerCase(), v])
      );

      const fbSecret = c.env.FB_APP_SECRET || c.env.FACEBOOK_APP_SECRET;
      if (!fbSecret) {
        log.error('Facebook Webhook: missing FB_APP_SECRET binding');
        return unauthorizedResponse(c, 'Webhook not configured');
      }

      const fbSignatureResult = await verifyWebhookSignature(
        'facebook',
        rawBody,
        fbHeaders,
        fbSecret
      );

      if (!fbSignatureResult.valid) {
        log.error('Facebook Webhook: Signature verification failed', {
          error: fbSignatureResult.error
        });
        c.executionCtx.waitUntil(recordWebhookSignatureFailure(c.env, 'facebook', fbSignatureResult.error || 'Invalid signature'));
        return unauthorizedResponse(c, fbSignatureResult.error || 'Invalid signature');
      }

      log.info('Facebook signature verified successfully');

      let body: FacebookWebhookBody;
      try {
        body = JSON.parse(rawBody) as FacebookWebhookBody;
      } catch (parseError) {
        return errorResponse(c, 'Invalid JSON payload');
      }

      // 輸入驗證
      if (!isFacebookWebhookBody(body)) {
        return errorResponse(c, 'Invalid webhook payload');
      }

      // 處理 Facebook 訊息
      if (body.object === 'page') {
        const fbDefer: DeferFn = (p) => c.executionCtx.waitUntil(p);
        let fbFailedEvents = 0;
        let fbLastError: Error | null = null;
        let fbTotalEvents = 0;

        for (const entry of body.entry) {
          if (!entry.messaging || !Array.isArray(entry.messaging)) continue;

          for (const messaging of entry.messaging) {
            if (messaging.message) {
              fbTotalEvents++;
              try {
                await processFacebookMessage(c.env, messaging, fbDefer);
              } catch (eventError) {
                fbFailedEvents++;
                fbLastError = eventError instanceof Error ? eventError : new Error(String(eventError));
                log.error('Failed to process Facebook event', {
                  error: safeErrorMessage(fbLastError),
                  fbFailedEvents
                });
              }
            }
          }
        }

        if (fbFailedEvents > 0) {
          c.executionCtx.waitUntil(
            alertWebhookFailure(c.env, {
              platform: 'facebook',
              failedEvents: fbFailedEvents,
              totalEvents: fbTotalEvents,
              lastError: fbLastError?.message || 'Unknown error',
            })
          );
          return errorResponse(c, `Failed to process ${fbFailedEvents}/${fbTotalEvents} Facebook events`, 500);
        }
      }

      return successResponse(c, null, 'Facebook webhook processed successfully');
    } catch (error) {
      return handleApiError(error, c);
    }
  },

  /**
   * Shopee Push (spec §5). Shopee disables pushes when the success rate drops, so the only
   * non-2xx answers are misconfiguration (503), bad signature (401), oversize (413) and enqueue failure (500).
   * Success is 200 with an EMPTY body. Never log the body: it carries buyer chat content.
   */
  async shopee(c: Context<{ Bindings: Bindings }>) {
    const pushKey = c.env.SHOPEE_PUSH_PARTNER_KEY;
    const callbackUrl = c.env.SHOPEE_PUSH_CALLBACK_URL;
    if (!pushKey || !callbackUrl) {
      log.error('Shopee Webhook: SHOPEE_PUSH_PARTNER_KEY or SHOPEE_PUSH_CALLBACK_URL not configured');
      return c.body(null, 503);
    }

    const body = await c.req.text();
    if (!validatePayloadSize(body, 1024 * 1024).valid) {
      log.error('Shopee Webhook: Payload too large', { size: body.length });
      return c.body(null, 413);
    }

    const auth = c.req.header('Authorization');
    // Shopee signs with either key for a day after a Console key reset; drop the PREVIOUS secret after that.
    const previousKey = c.env.SHOPEE_PUSH_PARTNER_KEY_PREVIOUS;
    if (
      !(await verifyShopeePush(callbackUrl, body, auth, pushKey)) &&
      !(previousKey && (await verifyShopeePush(callbackUrl, body, auth, previousKey)))
    ) {
      log.warn('Shopee Webhook: Signature verification failed', { bodyLength: body.length });
      c.executionCtx.waitUntil(recordWebhookSignatureFailure(c.env, 'shopee', 'Invalid signature'));
      return c.body(null, 401);
    }

    // The Console "Verify and Save" request has an unknown shape: any signed body without a
    // numeric code is acked and dropped. Code filtering is left to the consumer.
    let code: unknown;
    try {
      code = (JSON.parse(body) as { code?: unknown } | null)?.code;
    } catch {
      code = undefined;
    }
    if (typeof code !== 'number') {
      log.info('Shopee Webhook: signed request without push code acked', { bodyLength: body.length });
      return c.body(null, 200);
    }

    try {
      await c.env.LINE_MESSAGE_QUEUE.send({ type: 'shopee_webhook_event', rawBody: body, enqueuedAt: Date.now() });
    } catch (queueError) {
      const message = queueError instanceof Error ? queueError.message : String(queueError);
      log.error('Shopee Webhook: Failed to enqueue push', { code, error: message });
      c.executionCtx.waitUntil(
        alertWebhookFailure(c.env, { platform: 'shopee', failedEvents: 1, totalEvents: 1, lastError: message })
      );
      return c.body(null, 500);
    }

    log.info('Shopee Webhook: push enqueued', { code });
    return c.body(null, 200);
  }
};

// ==================== Hono Router Wrapper ====================
import { Hono } from 'hono';
import { nowISO } from '@/utils/timestamp'

/**
 * Webhook Router - Hono wrapper for webhook handlers
 * Provides a unified router interface for LINE and Facebook webhooks
 */
export const webhookRouter = new Hono<{ Bindings: Bindings }>();

// Mounted at /api/webhook by the route registry. LINE/Facebook are pre-registered in routes/pre-registry-routes.ts.
webhookRouter.post('/shopee', webhookBodyLimit, (c) => webhookHandler.shopee(c));

// Default export for route registry
export default webhookRouter;
