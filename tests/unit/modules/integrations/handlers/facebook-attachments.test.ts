import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findMessageMissingMedia, isDuplicateMessage, saveMessage, findOrCreateCustomer } = vi.hoisted(() => ({
  findMessageMissingMedia: vi.fn(),
  isDuplicateMessage: vi.fn(),
  saveMessage: vi.fn(),
  findOrCreateCustomer: vi.fn(),
}));

vi.mock('@/modules/integrations/services/webhook-media-service', () => ({ findMessageMissingMedia }));
vi.mock('@/modules/integrations/services/webhook-conversation-service', () => ({
  findOrCreateConversation: vi.fn(async () => ({ id: 'conv-1', assignedTeamId: null })),
  isDuplicateMessage,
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

const sendBatch = vi.fn(async (_batch: { body: Record<string, unknown> }[]) => {});
const env = { LINE_MESSAGE_QUEUE: { sendBatch } } as never;

const queued = () => sendBatch.mock.calls.flatMap(([batch]) => batch.map(({ body }) =>
  [body.messageId, body.mediaUrl, body.attachmentType, body.platformFileId]));
const allThree = [
  ['msg-1', 'https://cdn.example/1', 'image', 'mid-1'],
  ['msg-1', 'https://cdn.example/2', 'image', 'mid-1_1'],
  ['msg-1', 'https://cdn.example/3', 'video', 'mid-1_2'],
];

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
    isDuplicateMessage.mockResolvedValue(false);
  });

  it('queues one job per attachment of the one message', async () => {
    await run();

    expect(saveMessage).toHaveBeenCalledOnce();
    expect(queued()).toEqual(allThree);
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
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it('throws, so Facebook redelivers, when the customer cannot be resolved', async () => {
    findOrCreateCustomer.mockResolvedValue(null);

    await expect(run()).rejects.toThrow('Failed to find or create Facebook user');
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('fails the event when the queue refuses the jobs, then queues them on the redelivery', async () => {
    sendBatch.mockRejectedValueOnce(new Error('queue down'));
    await expect(run()).rejects.toThrow('queue down');

    sendBatch.mockClear();
    isDuplicateMessage.mockResolvedValue(true);
    findMessageMissingMedia.mockResolvedValue({ id: 'msg-1', conversationId: 'conv-1' });
    await run();

    expect(queued()).toEqual(allThree);
    expect(saveMessage).toHaveBeenCalledOnce();
  });

  it('queues nothing for a redelivery whose files are stored', async () => {
    isDuplicateMessage.mockResolvedValue(true);
    findMessageMissingMedia.mockResolvedValue(null);

    await run();

    expect(sendBatch).not.toHaveBeenCalled();
  });

  it('stores nothing again when a redelivery lost the insert race', async () => {
    saveMessage.mockImplementation(async (...args: unknown[]) => {
      (args[9] as { duplicate?: boolean }).duplicate = true;
      return 'msg-1';
    });

    await run();

    expect(sendBatch).not.toHaveBeenCalled();
  });
});
