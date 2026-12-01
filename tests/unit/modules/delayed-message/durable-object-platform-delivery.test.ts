import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  sendWithRetry,
  sendFacebookMessage,
  sendLineMessage,
  sendToPlatform,
} from '@/durable-objects/delayed-message/retry-handler';
import type { PendingMessage, SchedulerLogger } from '@/durable-objects/delayed-message/types';

const shopeeMocks = vi.hoisted(() => ({ sendShopeeReply: vi.fn() }));
vi.mock('@/modules/integrations/services/shopee/shopee-chat-sender', () => shopeeMocks);
import type { Bindings } from '@/types';

const mockFetch = vi.fn();
global.fetch = mockFetch;

const logger: SchedulerLogger = {
  info: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  critical: vi.fn(),
};

function makeMessage(overrides: Partial<PendingMessage> = {}): PendingMessage {
  return {
    id: 'delayed-001',
    conversationId: 'conv-001',
    agentId: 'agent-001',
    content: 'Scheduled hello',
    messageType: 'text',
    platform: 'line',
    recipientPlatformId: 'recipient-001',
    scheduledAt: Date.now() + 60_000,
    status: 'pending',
    createdAt: Date.now(),
    ...overrides,
  };
}

function makeEnv(): Bindings {
  return {
    LINE_CHANNEL_ACCESS_TOKEN: 'line-token',
    FB_PAGE_ACCESS_TOKEN: 'facebook-token',
  } as Bindings;
}

describe('DelayedMessageScheduler platform delivery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockResolvedValue(new Response('{}', { status: 200 }));
  });

  it('sends LINE delayed messages through the LINE push endpoint', async () => {
    const message = makeMessage({
      platform: 'line',
      recipientPlatformId: 'U123',
      content: 'LINE delayed message',
    });

    const result = await sendLineMessage(message, makeEnv(), logger);

    expect(result).toBe(true);
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.line.me/v2/bot/message/push',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer line-token',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          to: 'U123',
          messages: [{ type: 'text', text: 'LINE delayed message' }],
        }),
      })
    );
  });

  it('sends Facebook delayed messages through the Messenger endpoint', async () => {
    const message = makeMessage({
      platform: 'facebook',
      recipientPlatformId: 'FB123',
      content: 'Facebook delayed message',
    });

    const result = await sendFacebookMessage(message, makeEnv(), logger);

    expect(result).toBe(true);
    expect(mockFetch).toHaveBeenCalledWith(
      'https://graph.facebook.com/v25.0/me/messages',
      expect.objectContaining({
        method: 'POST',
        headers: { Authorization: 'Bearer facebook-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_type: 'RESPONSE',
          recipient: { id: 'FB123' },
          message: { text: 'Facebook delayed message' },
        }),
      })
    );
  });

  it('fails unsupported delayed-message platforms before delivery', async () => {
    await expect(
      sendToPlatform(
        { ...makeMessage(), platform: 'whatsapp' } as unknown as PendingMessage,
        makeEnv(),
        logger
      )
    ).rejects.toThrow('Unsupported platform: whatsapp');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('fails a Shopee delayed message permanently when the Chat API is not granted: no backoff', async () => {
    vi.useFakeTimers();
    shopeeMocks.sendShopeeReply.mockResolvedValue({ sent: 0, total: 1, platformMessageId: null, error: '尚未開通 Shopee Chat API 發訊權限', requestIds: [] });
    const message = makeMessage({ platform: 'shopee' });
    const put = vi.fn();
    const deps = {
      env: makeEnv(),
      storage: { put, delete: vi.fn() },
      doId: 'do-1',
      pendingMessages: new Map(),
      metrics: { retryAttemptsTotal: 0 },
      logger,
    } as unknown as Parameters<typeof sendWithRetry>[1];

    const result = await sendWithRetry(message, deps);

    expect(result.success).toBe(false);
    expect((result.error as Error).message).toBe('尚未開通 Shopee Chat API 發訊權限');
    expect(mockFetch).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled(); // waitBeforeRetry persists state; never reached
    expect(deps.metrics.retryAttemptsTotal).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});
