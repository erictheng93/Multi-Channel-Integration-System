/**
 * Consumer of line-message-dlq: events that failed every retry.
 *
 * The webhook already answered 200, so this is the last copy. It is kept in KV (the payload
 * carries customer content: never log it) for DLQ_PAYLOAD_TTL_SECONDS, then an operator alert
 * is raised through the same channel as other webhook failures.
 */
import type { Bindings, LineQueuePayload } from '@/types/bindings';
import { alertWebhookFailure } from '@/utils/webhook-alert';
import { createContextLogger } from '@/utils/logger';

const log = createContextLogger('LineMessageDLQ');

export const LINE_DLQ_NAME = 'line-message-dlq';
export const DLQ_PAYLOAD_KEY_PREFIX = 'dlq:line:';
/** Long enough to notice and replay by hand, short enough not to hoard customer messages */
const DLQ_PAYLOAD_TTL_SECONDS = 30 * 24 * 60 * 60;

export async function handleLineDeadLetters(
  batch: MessageBatch<LineQueuePayload>,
  env: Bindings
): Promise<void> {
  const stored = new Map<'line' | 'shopee', string[]>();

  for (const message of batch.messages) {
    const type = message.body?.type ?? 'outbound_message';
    const key = `${DLQ_PAYLOAD_KEY_PREFIX}${message.id}`;
    try {
      await env.CACHE.put(key, JSON.stringify(message.body), { expirationTtl: DLQ_PAYLOAD_TTL_SECONDS });
      message.ack();
      const platform = type === 'shopee_webhook_event' ? 'shopee' : 'line';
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
}
