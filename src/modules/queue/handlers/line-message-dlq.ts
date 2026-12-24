/**
 * Consumer of line-message-dlq: events that failed every retry.
 *
 * The webhook already answered 200, so this is the last copy. It is kept in KV (the payload
 * carries customer content: never log it) for DLQ_PAYLOAD_TTL_SECONDS, recorded as a webhook
 * failure, and every admin gets an in-app notice.
 */
import type { Bindings, LineQueuePayload } from '@/types/bindings';
import { notifyAdmins } from '@/utils/admin-notification';
import { alertWebhookFailure } from '@/utils/webhook-alert';
import { createContextLogger } from '@/utils/logger';

const log = createContextLogger('LineMessageDLQ');

export const LINE_DLQ_NAME = 'line-message-dlq';
export const DLQ_PAYLOAD_KEY_PREFIX = 'dlq:line:';
/** Epoch ms of the last admin notice. Outside DLQ_PAYLOAD_KEY_PREFIX so it is never listed as an event. */
const DLQ_NOTIFIED_AT_KEY = 'dlq-notified-at';
/** An outage dead-letters many batches: one notice per window, the quota cron announces the rest. */
const NOTICE_COOLDOWN_MS = 10 * 60 * 1000;
/** Long enough to notice and replay by hand, short enough not to hoard customer messages */
const DLQ_PAYLOAD_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface DeadLetterMeta {
  /** Epoch ms */
  storedAt: number;
}

export async function handleLineDeadLetters(
  batch: MessageBatch<LineQueuePayload>,
  env: Bindings
): Promise<void> {
  const stored = new Map<'line' | 'facebook' | 'shopee', string[]>();

  for (const message of batch.messages) {
    const type = message.body?.type ?? 'outbound_message';
    if (type === 'health_probe') {
      message.ack();
      continue;
    }
    const key = `${DLQ_PAYLOAD_KEY_PREFIX}${message.id}`;
    try {
      const metadata: DeadLetterMeta = { storedAt: Date.now() };
      await env.CACHE.put(key, JSON.stringify(message.body), { expirationTtl: DLQ_PAYLOAD_TTL_SECONDS, metadata });
      message.ack();
      const platform = type === 'shopee_webhook_event' ? 'shopee'
        : message.body.type === 'media_processing' && message.body.platform === 'facebook' ? 'facebook' : 'line';
      stored.set(platform, [...(stored.get(platform) ?? []), key]);
      log.error('Dead-lettered event kept in KV', { key, type });
    } catch (error) {
      // Stays on the queue until KV accepts it (max_retries in wrangler.toml)
      log.error('Failed to keep dead-lettered event', { key, type }, error instanceof Error ? error : String(error));
      message.retry({ delaySeconds: Math.min(600 * message.attempts, 43200) });
    }
  }

  for (const [platform, keys] of stored) {
    await alertWebhookFailure(env, {
      platform,
      failedEvents: keys.length,
      totalEvents: batch.messages.length,
      lastError: `Dead-lettered after all retries; payload kept 30 days in KV CACHE: ${keys.join(', ')}`,
    });
  }

  if (stored.size > 0) {
    await notifyDeadLetters(env, [...stored.values()].flat());
  }
}

/**
 * Tell the admins about events stored since the last notice. Called by the consumer with the keys it just
 * wrote (KV list lags behind writes), and by the quota cron (four times a day) without any, which announces
 * whatever the cooldown or a failed notice left out. Never throws.
 */
export async function notifyDeadLetters(env: Bindings, justStored: string[] = []): Promise<void> {
  try {
    const now = Date.now();
    const lastNotice = Number(await env.CACHE.get(DLQ_NOTIFIED_AT_KEY)) || 0;
    if (now - lastNotice < NOTICE_COOLDOWN_MS) return;

    const listed = await env.CACHE.list<DeadLetterMeta>({ prefix: DLQ_PAYLOAD_KEY_PREFIX });
    const fresh = new Set(justStored);
    for (const key of listed.keys) {
      if ((key.metadata?.storedAt ?? 0) > lastNotice) fresh.add(key.name);
    }
    if (fresh.size === 0) return;

    const sent = await notifyAdmins(env, {
      title: '客戶訊息處理失敗',
      content: `有 ${fresh.size} 則訊息重試後仍處理失敗，對話裡可能看不到。內容保留 30 天，請到「頻道」頁面查看。`,
      data: { kind: 'dead_letters', count: fresh.size },
    });
    if (sent) await env.CACHE.put(DLQ_NOTIFIED_AT_KEY, String(now));
  } catch (error) {
    log.error('Dead letter notice failed', {}, error instanceof Error ? error : String(error));
  }
}
