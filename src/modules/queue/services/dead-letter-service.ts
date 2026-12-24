// Dead-lettered inbound events kept in KV by line-message-dlq.ts: list them for an admin and put them
// back on the queue. Payloads carry customer content: never log them.
import { and, eq, inArray } from 'drizzle-orm';
import type { DeadLetterItem, ListDeadLettersData, ReplayDeadLettersData } from '@shared/api-contracts';
import type { Bindings, LineQueuePayload } from '@/types/bindings';
import { createDbClient } from '@/db/drizzle-factory';
import { customers } from '@/db/schema';
import { createContextLogger } from '@/utils/logger';
import { parseShopeeWebchat } from '@modules/integrations/handlers/shopee-event-processor';
import { DLQ_PAYLOAD_KEY_PREFIX, type DeadLetterMeta } from '../handlers/line-message-dlq';

const log = createContextLogger('DeadLetters');

/** One KV read per item, so a page stays well inside the Worker subrequest limit. */
export const DEAD_LETTER_PAGE_SIZE = 50;
const PREVIEW_LENGTH = 80;

const MESSAGE_LABELS: Record<string, string> = {
  image: '[圖片]', video: '[影片]', audio: '[語音]', file: '[檔案]', sticker: '[貼圖]', location: '[位置]',
};

type Described = Pick<DeadLetterItem, 'platform' | 'preview' | 'replayable'> & { lineUserId?: string; customerName?: string };

/**
 * Follow events are not replayable: they would run out of order, and the customer is created by their next
 * message anyway. Outbound messages are not either: a replay could send a customer the same message twice.
 */
export function isReplayable(payload: LineQueuePayload): boolean {
  if (payload.type === 'line_webhook_event') return payload.event.type === 'message';
  return payload.type === 'shopee_webhook_event' || payload.type === 'media_processing';
}

function describe(payload: LineQueuePayload): Described {
  const replayable = isReplayable(payload);
  if (payload.type === 'line_webhook_event') {
    const { event } = payload;
    const message = event.message;
    const preview = message
      ? (message.type === 'text' ? message.text ?? '' : MESSAGE_LABELS[message.type] ?? `[${message.type}]`)
      : ({ follow: '加入好友', unfollow: '封鎖或刪除好友' }[event.type as string] ?? '其他事件');
    return { platform: 'line', preview, replayable, lineUserId: event.source?.userId };
  }
  if (payload.type === 'media_processing') {
    if (payload.platform === 'facebook') {
      // DeadLetterItem has no 'facebook' platform: the name is what keeps the card from saying LINE
      const label = payload.title || MESSAGE_LABELS[payload.attachmentType] || '';
      return { platform: 'line', preview: `對話附件 ${label}`.trim(), replayable, customerName: 'Facebook 客戶' };
    }
    return { platform: 'line', preview: `對話附件 ${payload.fileName ?? MESSAGE_LABELS[payload.lineMessageType] ?? ''}`.trim(), replayable };
  }
  if (payload.type === 'shopee_webhook_event') {
    try {
      const push = JSON.parse(payload.rawBody) as { shop_id?: unknown; data?: unknown };
      const message = parseShopeeWebchat(Number(push.shop_id), push.data);
      if (message) return { platform: 'shopee', preview: message.content, replayable, customerName: message.buyerName };
    } catch {
      // Unreadable payloads are exactly what ends up here: still list them
    }
    return { platform: 'shopee', preview: '無法辨識的事件', replayable };
  }
  return { platform: 'line', preview: '系統發送的訊息', replayable };
}

export async function listDeadLetters(env: Bindings): Promise<ListDeadLettersData> {
  const listed = await env.CACHE.list<DeadLetterMeta>({ prefix: DLQ_PAYLOAD_KEY_PREFIX });
  const newest = listed.keys
    .map((key) => ({ name: key.name, storedAt: key.metadata?.storedAt ?? 0 }))
    .sort((a, b) => b.storedAt - a.storedAt)
    .slice(0, DEAD_LETTER_PAGE_SIZE);

  const found = (await Promise.all(newest.map(async ({ name, storedAt }) => {
    const payload = await env.CACHE.get<LineQueuePayload>(name, 'json');
    return payload ? { id: name.slice(DLQ_PAYLOAD_KEY_PREFIX.length), storedAt, ...describe(payload) } : null;
  }))).filter((item) => item !== null);

  const names = await lineCustomerNames(env, found.flatMap((item) => item.lineUserId ?? []));
  return {
    // Keys already replayed can linger in a KV list for a minute; the ones without a value are dropped above
    total: listed.keys.length - (newest.length - found.length),
    items: found.map(({ lineUserId, customerName, storedAt, preview, ...item }) => ({
      ...item,
      storedAt: storedAt ? new Date(storedAt).toISOString() : null,
      preview: preview.slice(0, PREVIEW_LENGTH),
      customerName: customerName ?? names.get(lineUserId ?? '') ?? null,
    })),
  };
}

async function lineCustomerNames(env: Bindings, userIds: string[]): Promise<Map<string, string | null>> {
  if (userIds.length === 0) return new Map();
  const rows = await createDbClient(env.DB)
    .select({ userId: customers.platformUserId, name: customers.displayName })
    .from(customers)
    .where(and(eq(customers.platform, 'line'), inArray(customers.platformUserId, [...new Set(userIds)])));
  return new Map(rows.map((row) => [row.userId, row.name]));
}

/**
 * Queue the kept events again. The copy is deleted only once the queue has accepted it; processing dedupes
 * by platform message id, so a repeated replay is harmless. An event that fails again is dead-lettered again.
 */
export async function replayDeadLetters(env: Bindings, ids: string[]): Promise<ReplayDeadLettersData> {
  const replayed: string[] = [];
  const failed: string[] = [];
  for (const id of new Set(ids)) {
    const key = `${DLQ_PAYLOAD_KEY_PREFIX}${id}`;
    try {
      const payload = await env.CACHE.get<LineQueuePayload>(key, 'json');
      if (!payload || !isReplayable(payload)) {
        failed.push(id);
        continue;
      }
      await env.LINE_MESSAGE_QUEUE.send(payload.type === 'line_webhook_event' ? { ...payload, replayed: true } : payload);
      replayed.push(id);
      await env.CACHE.delete(key).catch((error: unknown) =>
        log.warn('Replayed event could not be removed from KV', { key, error: String(error) }));
    } catch (error) {
      log.error('Dead letter replay failed', { key }, error instanceof Error ? error : String(error));
      failed.push(id);
    }
  }
  return { replayed, failed };
}
