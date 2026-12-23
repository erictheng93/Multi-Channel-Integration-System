import { beforeEach, describe, expect, it, vi } from 'vitest';

const { processFacebookMedia, saveMessage, findOrCreateCustomer } = vi.hoisted(() => ({
  processFacebookMedia: vi.fn(),
  saveMessage: vi.fn(),
  findOrCreateCustomer: vi.fn(),
}));

vi.mock('@/modules/integrations/services/webhook-media-service', () => ({ processFacebookMedia }));
vi.mock('@/modules/integrations/services/webhook-conversation-service', () => ({
  findOrCreateConversation: vi.fn(async () => ({ id: 'conv-1', assignedTeamId: null })),
  isDuplicateMessage: vi.fn(async () => false),
  notifyNewConversation: vi.fn(),
  saveMessage,
}));
vi.mock('@/modules/integrations/services/webhook-customer-service', () => ({
  findOrCreateCustomer,
  triggerBackgroundSyncIfNeeded: vi.fn(),
}));
vi.mock('@/services/websocket-broadcast-service', () => ({
  WebSocketBroadcastService: vi.fn().mockImplementation(function () {
    return { broadcastNewMessage: vi.fn(), broadcastMessageEvent: vi.fn() };
  }),
}));
vi.mock('@modules/activities', () => ({
  ActivityService: vi.fn().mockImplementation(function () {
    return { logActivity: vi.fn() };
  }),
}));

import { processFacebookMessage } from '@/modules/integrations/handlers/facebook-event-processor';

const attachment = (type: string, n: number) => ({ type, payload: { url: `https://cdn.example/${n}` } });
const messaging = {
  sender: { id: 'fb-user-1' },
  message: { mid: 'mid-1', attachments: [attachment('image', 1), attachment('image', 2), attachment('video', 3)] },
} as never;

const doFetch = vi.fn(async (_request: Request) => new Response('ok'));
const env = {
  CUSTOMER_CONVERSATION_DO: { idFromName: vi.fn(), get: vi.fn(() => ({ fetch: doFetch })) },
} as never;

async function run(event = messaging) {
  const deferred: Promise<unknown>[] = [];
  await processFacebookMessage(env, event, (p) => { deferred.push(p); });
  await Promise.all(deferred);
}

describe('processFacebookMessage attachments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findOrCreateCustomer.mockResolvedValue({ id: 7, displayName: 'C' });
    saveMessage.mockResolvedValue('msg-1');
  });

  it('stores every attachment on the one message', async () => {
    await run();

    expect(saveMessage).toHaveBeenCalledOnce();
    expect(processFacebookMedia.mock.calls.map((call) => [call[1], call[2], call[3], call[4]])).toEqual([
      ['msg-1', 'https://cdn.example/1', 'image', 'mid-1'],
      ['msg-1', 'https://cdn.example/2', 'image', 'mid-1_1'],
      ['msg-1', 'https://cdn.example/3', 'video', 'mid-1_2'],
    ]);
  });

  it('never downloads a link the customer shared', async () => {
    const shared = {
      sender: { id: 'fb-user-1' },
      message: { mid: 'mid-2', text: 'look', attachments: [attachment('fallback', 1), attachment('template', 2)] },
    } as never;
    const noPayload = {
      sender: { id: 'fb-user-1' },
      message: { mid: 'mid-3', attachments: [{ type: 'fallback', payload: null }] },
    } as never;

    await run(shared);
    await run(noPayload);

    expect(saveMessage).toHaveBeenCalledTimes(2);
    expect(processFacebookMedia).not.toHaveBeenCalled();
  });

  it('throws, so Facebook redelivers, when the customer cannot be resolved', async () => {
    findOrCreateCustomer.mockResolvedValue(null);

    await expect(run()).rejects.toThrow('Failed to find or create Facebook user');
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('sends the stored files to open conversation views', async () => {
    processFacebookMedia.mockResolvedValue({ id: 'att' });

    await run();

    const request = doFetch.mock.calls[0]?.[0] as Request;
    expect(new URL(request.url).pathname).toBe('/notify-message-updated');
    expect(await request.json()).toEqual({
      conversationId: 'conv-1',
      messageId: 'msg-1',
      data: { file_attachments: [{ id: 'att' }, { id: 'att' }, { id: 'att' }] },
    });
  });

  it('stores nothing again when a redelivery lost the insert race', async () => {
    saveMessage.mockImplementation(async (...args: unknown[]) => {
      (args[9] as { duplicate?: boolean }).duplicate = true;
      return 'msg-1';
    });

    await run();

    expect(processFacebookMedia).not.toHaveBeenCalled();
  });
});
