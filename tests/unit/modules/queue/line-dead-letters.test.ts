import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/webhook-alert', () => ({ alertWebhookFailure: vi.fn() }));
vi.mock('@/utils/admin-notification', () => ({ notifyAdmins: vi.fn(async () => true) }));
vi.mock('@/modules/integrations/services/webhook-media-service', () => ({
  processLineMedia: vi.fn().mockResolvedValue([]),
}));

import { alertWebhookFailure } from '@/utils/webhook-alert';
import { notifyAdmins } from '@/utils/admin-notification';
import { queue } from '@/runtime/worker-handlers';
import { listDeadLetters } from '@/modules/queue/services/dead-letter-service';
import { notifyDeadLetters } from '@/modules/queue/handlers/line-message-dlq';
import { LineMessageQueueConsumer } from '@/modules/queue/handlers/line-message-queue';

const kv = new Map<string, { value: string; metadata?: { storedAt: number } }>();
const put = vi.fn(async (key: string, value: string, options?: { metadata?: { storedAt: number } }) => {
  kv.set(key, { value, metadata: options?.metadata });
});
const env = {
  CACHE: {
    put,
    get: async (key: string, type?: 'json') => {
      const value = kv.get(key)?.value ?? null;
      return type === 'json' && value ? JSON.parse(value) : value;
    },
    list: async ({ prefix }: { prefix: string }) => ({
      keys: [...kv].filter(([name]) => name.startsWith(prefix)).map(([name, { metadata }]) => ({ name, metadata })),
    }),
  },
} as never;

const event = { type: 'line_webhook_event', event: { type: 'message', message: { text: 'secret' } }, enqueuedAt: 0 };
const deadLetter = (id = 'q-1') => ({ id, body: event, attempts: 1, ack: vi.fn(), retry: vi.fn() });

describe('LINE queue failures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    kv.clear();
  });
  afterEach(() => vi.useRealTimers());

  it('counts a dead-lettered Facebook attachment as a Facebook failure', async () => {
    const message = { ...deadLetter(), body: { type: 'media_processing', platform: 'facebook', mediaUrl: 'https://cdn/x', attachmentType: 'image' } };
    await queue({ queue: 'line-message-dlq', messages: [message] } as never, env);

    expect(alertWebhookFailure).toHaveBeenCalledWith(env, expect.objectContaining({ platform: 'facebook' }));
    const [item] = (await listDeadLetters(env)).items;
    expect(item).toMatchObject({ customerName: 'Facebook 客戶', preview: '對話附件 [圖片]', replayable: true });
  });

  it('retries with a delay that grows with the attempt count', async () => {
    const delays: number[] = [];
    for (const attempts of [1, 2, 3, 20]) {
      const message = {
        body: { type: 'media_processing', messageId: 'm', lineMessageId: 'l' },
        attempts,
        ack: vi.fn(),
        retry: vi.fn((options: { delaySeconds: number }) => delays.push(options.delaySeconds)),
      };
      await new LineMessageQueueConsumer({} as never).processBatch({ messages: [message] } as never);
    }
    expect(delays).toEqual([30, 120, 480, 43200]);
  });

  it('keeps a dead-lettered payload with a TTL, alerts without its content, then acks', async () => {
    const message = deadLetter();
    await queue({ queue: 'line-message-dlq', messages: [message] } as never, env);

    expect(put).toHaveBeenCalledWith('dlq:line:q-1', JSON.stringify(event), { expirationTtl: 2592000, metadata: { storedAt: expect.any(Number) } });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(alertWebhookFailure).toHaveBeenCalledWith(env, expect.objectContaining({ platform: 'line', failedEvents: 1 }));
    expect(JSON.stringify(vi.mocked(alertWebhookFailure).mock.calls[0]?.[1])).not.toContain('secret');
  });

  it('leaves the event on the queue when it cannot be kept', async () => {
    put.mockRejectedValueOnce(new Error('kv down'));
    const message = deadLetter();
    await queue({ queue: 'line-message-dlq', messages: [message] } as never, env);

    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 600 });
  });

  const deliver = (...ids: string[]) =>
    queue({ queue: 'line-message-dlq', messages: ids.map(deadLetter) } as never, env);
  const announced = () => vi.mocked(notifyAdmins).mock.calls.map(([, notice]) => notice.data.count);

  it('tells the admins once per burst, and the cron announces what the cooldown held back', async () => {
    vi.useFakeTimers();
    await deliver('a', 'b');
    vi.advanceTimersByTime(60_000);
    await deliver('c');
    expect(announced()).toEqual([2]);

    vi.advanceTimersByTime(10 * 60_000);
    await notifyDeadLetters(env);
    await notifyDeadLetters(env);
    vi.advanceTimersByTime(60 * 60_000);
    await notifyDeadLetters(env);
    expect(announced()).toEqual([2, 1]);
    expect(JSON.stringify(vi.mocked(notifyAdmins).mock.calls.map(([, notice]) => notice))).not.toContain('secret');
  });

  it('announces again later when the notice could not be created', async () => {
    vi.mocked(notifyAdmins).mockResolvedValueOnce(false);
    await deliver('a');
    await notifyDeadLetters(env);
    expect(announced()).toEqual([1, 1]);
  });

  it('drops a dead-lettered health probe without a notice', async () => {
    const probe = { ...deadLetter('p'), body: { type: 'health_probe', enqueuedAt: 0 } };
    await queue({ queue: 'line-message-dlq', messages: [probe] } as never, env);
    expect(probe.ack).toHaveBeenCalledOnce();
    expect(kv.size).toBe(0);
    expect(notifyAdmins).not.toHaveBeenCalled();
  });
});
