import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/webhook-alert', () => ({ alertWebhookFailure: vi.fn() }));
vi.mock('@/modules/integrations/services/webhook-media-service', () => ({
  processLineMedia: vi.fn().mockResolvedValue([]),
}));

import { alertWebhookFailure } from '@/utils/webhook-alert';
import { queue } from '@/runtime/worker-handlers';
import { LineMessageQueueConsumer } from '@/modules/queue/handlers/line-message-queue';

const put = vi.fn(async (_key: string, _value: string, _options: unknown) => undefined);
const env = { CACHE: { put } } as never;

const event = { type: 'line_webhook_event', event: { type: 'message', message: { text: 'secret' } }, enqueuedAt: 0 };
const deadLetter = () => ({ id: 'q-1', body: event, attempts: 1, ack: vi.fn(), retry: vi.fn() });

describe('LINE queue failures', () => {
  beforeEach(() => vi.clearAllMocks());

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

    expect(put).toHaveBeenCalledWith('dlq:line:q-1', JSON.stringify(event), { expirationTtl: 2592000 });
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
});
