import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono, type Context, type Next } from 'hono';
import type { Bindings } from '@/types';

type ExistingMessage = {
  id: string;
  senderType: string;
  agentSenderId: string;
  isRecalled: boolean;
  recallDeadline: string | null;
  isSent: boolean;
  deliveryStatus: string | null;
  metadata: string | null;
};

const handlerMocks = vi.hoisted(() => ({
  selectGet: vi.fn(),
  updateSet: vi.fn(),
  updateWhere: vi.fn(),
  cancelBufferedDelivery: vi.fn(),
  recallMessage: vi.fn(),
  broadcastMessageEvent: vi.fn(),
  logActivity: vi.fn(),
  fetch: vi.fn(),
  notify: vi.fn(),
  markFailed: vi.fn(),
}));

vi.mock('@/modules/conversations/services/message-delivery-service', () => ({
  MessageDeliveryService: vi.fn(function () {
    return { markFailed: handlerMocks.markFailed };
  }),
  retryWrite: async (write: () => Promise<unknown>) => {
    try { return await write(); } catch { return await write(); }
  },
}));

function makeSelectChain() {
  const chain = {
    from: vi.fn(() => chain),
    where: vi.fn(() => chain),
    get: handlerMocks.selectGet,
  };
  return chain;
}

vi.mock('@/middleware/auth', () => ({
  jwtAuth: vi.fn(async (c: Context, next: Next) => {
    c.set('user', { id: 'agent-1', role: 'agent' });
    c.set('jwtPayload', {
      userId: 'agent-1',
      username: 'agent',
      role: 'agent',
      primaryTeamId: 1,
    });
    return next();
  }),
}));

vi.mock('@/db/drizzle-factory', () => ({
  createDbClient: vi.fn(() => ({
    select: vi.fn(() => makeSelectChain()),
    update: vi.fn(() => ({
      set: handlerMocks.updateSet,
    })),
  })),
}));

vi.mock('@/modules/conversations/services/buffered-send-scheduler', () => ({
  scheduleBufferedDelivery: vi.fn(),
  downgradeBufferedMessage: vi.fn(),
  cancelBufferedDelivery: handlerMocks.cancelBufferedDelivery,
}));

vi.mock('@modules/messaging/services/message-recall-service', () => ({
  MessageRecallService: vi.fn(function () {
    return {
      recallMessage: handlerMocks.recallMessage,
    };
  }),
}));

vi.mock('@/services/websocket-broadcast-service', () => ({
  WebSocketBroadcastService: vi.fn(function () {
    return {
      broadcastMessageEvent: handlerMocks.broadcastMessageEvent,
    };
  }),
}));

vi.mock('@modules/activities', () => ({
  ActivityService: vi.fn(function () {
    return {
      logActivity: handlerMocks.logActivity,
    };
  }),
  ACTIVITY_ACTIONS: {
    MESSAGE_RECALL: 'message_recall',
  },
  RESOURCE_TYPES: {
    MESSAGE: 'message',
  },
}));

vi.mock('@/utils/timestamp', () => ({
  nowISO: vi.fn(() => '2026-01-15T12:00:00Z'),
  nowMs: vi.fn(() => 1768483200000),
}));

vi.mock('@/utils/logger', () => ({
  createContextLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })),
}));

vi.mock('@/core/error-handler', () => ({
  globalErrorHandler: {
    handleError: vi.fn((c: Context, error: unknown) => c.json({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }, 500)),
  },
}));

vi.mock('@/services/permission-service', () => ({
  PermissionService: {
    checkPermission: vi.fn(async () => true),
  },
}));

vi.mock('@modules/conversations/services/message-service', () => ({
  MessageRequestService: {
    validateAndParse: vi.fn(),
  },
  MessageService: vi.fn(),
}));

import { PermissionService } from '@/services/permission-service';
import conversationMessagesHandler from '@/modules/conversations/handlers/conversation-messages';

function makeEnv(): Bindings {
  return {
    DB: {},
    CACHE: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
    CUSTOMER_CONVERSATION_DO: { idFromName: vi.fn((name: string) => name), get: vi.fn(() => ({ fetch: handlerMocks.notify })) },
  } as unknown as Bindings;
}

function makeApp() {
  const app = new Hono<{ Bindings: Bindings }>();
  app.route('/api/conversations', conversationMessagesHandler);
  return app;
}

function makeExisting(overrides: Partial<ExistingMessage> = {}): ExistingMessage {
  return {
    id: 'msg-1',
    senderType: 'agent',
    agentSenderId: 'agent-1',
    isRecalled: false,
    recallDeadline: '2027-01-15T12:01:00Z',
    isSent: false,
    deliveryStatus: 'buffered',
    metadata: JSON.stringify({ platform: 'line' }),
    ...overrides,
  };
}

async function recall(overrides: Partial<ExistingMessage> = {}) {
  handlerMocks.selectGet.mockResolvedValueOnce(makeExisting(overrides));
  return makeApp().request(
    '/api/conversations/conv-1/messages/msg-1',
    { method: 'DELETE' },
    makeEnv()
  );
}

describe('conversation message recall handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // the 403 cases never consume their queued row
    handlerMocks.selectGet.mockReset();
    handlerMocks.updateSet.mockReturnValue({ where: handlerMocks.updateWhere });
    handlerMocks.updateWhere.mockResolvedValue(undefined);
    handlerMocks.cancelBufferedDelivery.mockResolvedValue(true);
    handlerMocks.recallMessage.mockResolvedValue({
      success: true,
      messageId: 'msg-1',
      recalledAt: '2026-01-15T12:00:00Z',
      canRecall: true,
    });
    handlerMocks.broadcastMessageEvent.mockResolvedValue(undefined);
    handlerMocks.logActivity.mockResolvedValue(undefined);
    handlerMocks.fetch.mockResolvedValue(new Response('{}', { status: 200 }));
    global.fetch = handlerMocks.fetch;
  });

  it('recalls a buffered message after the scheduler cancel succeeds', async () => {
    const response = await recall();

    expect(response.status).toBe(200);
    expect(handlerMocks.cancelBufferedDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ DB: expect.anything() }),
      { messageId: 'msg-1', conversationId: 'conv-1' }
    );
    expect(handlerMocks.recallMessage).toHaveBeenCalledWith(
      'msg-1',
      'agent-1',
      undefined,
      { deadlineAlreadyEnforced: true }
    );
    expect(handlerMocks.updateSet).toHaveBeenCalledWith(expect.objectContaining({
      isRecalled: true,
      content: '[This message has been recalled]',
    }));
    expect(handlerMocks.fetch).not.toHaveBeenCalled();
  });

  it('still recalls a cancelled message when the recall service fails', async () => {
    handlerMocks.recallMessage.mockResolvedValueOnce({ success: false, messageId: 'msg-1', error: 'd1 blip' });
    handlerMocks.updateWhere.mockRejectedValueOnce(new Error('d1 blip'));

    const response = await recall();

    expect(response.status).toBe(200);
    expect(handlerMocks.updateSet).toHaveBeenLastCalledWith(expect.objectContaining({ isRecalled: true }));
    expect(handlerMocks.markFailed).not.toHaveBeenCalled();
  });

  it('marks a cancelled message failed, so it can be resent, when the recall cannot be written', async () => {
    handlerMocks.recallMessage.mockResolvedValueOnce({ success: false, messageId: 'msg-1', error: 'd1 down' });
    handlerMocks.updateWhere.mockRejectedValue(new Error('d1 down'));

    const response = await recall();

    expect(response.status).toBe(500);
    expect(handlerMocks.markFailed).toHaveBeenCalledWith('msg-1', expect.stringContaining('撤回失敗'));
  });

  it('tells open conversation views that the message was recalled', async () => {
    handlerMocks.notify.mockResolvedValue(new Response('{}'));

    await recall();

    const request = handlerMocks.notify.mock.calls[0]?.[0] as Request;
    expect(request.url).toContain('/notify-message-updated');
    expect(await request.json()).toEqual({
      conversationId: 'conv-1',
      messageId: 'msg-1',
      data: { isRecalled: true, recalledAt: '2026-01-15T12:00:00Z' },
    });
  });

  it.each([
    ['recall', { method: 'DELETE' }],
    ['edit', { method: 'PUT', body: JSON.stringify({ content: 'x' }), headers: { 'Content-Type': 'application/json' } }],
  ])('refuses to %s once the sender lost access to the conversation', async (_action, init) => {
    vi.mocked(PermissionService.checkPermission).mockResolvedValueOnce(false);
    handlerMocks.selectGet.mockResolvedValueOnce(makeExisting());

    const response = await makeApp().request('/api/conversations/conv-1/messages/msg-1', init, makeEnv());

    expect(response.status).toBe(403);
    expect(handlerMocks.cancelBufferedDelivery).not.toHaveBeenCalled();
    expect(handlerMocks.updateSet).not.toHaveBeenCalled();
  });

  it('rejects a buffered recall when scheduler cancel says the deadline passed', async () => {
    handlerMocks.cancelBufferedDelivery.mockResolvedValueOnce(false);

    const response = await recall();
    const body = await response.json() as { success: boolean; error: string };

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Message recall deadline has passed');
    expect(handlerMocks.recallMessage).not.toHaveBeenCalled();
    expect(handlerMocks.updateSet).not.toHaveBeenCalled();
  });

  it('rejects an already-delivered LINE message before recall service work', async () => {
    const response = await recall({
      isSent: true,
      deliveryStatus: 'sent',
      metadata: JSON.stringify({ platform: 'line' }),
    });
    const body = await response.json() as { success: boolean; error: string };

    expect(response.status).toBe(400);
    expect(body.error).toContain('LINE');
    expect(handlerMocks.cancelBufferedDelivery).not.toHaveBeenCalled();
    expect(handlerMocks.recallMessage).not.toHaveBeenCalled();
  });

  it('allows an already-delivered Facebook message to enter the platform delete branch', async () => {
    const response = await recall({
      isSent: true,
      deliveryStatus: 'sent',
      metadata: JSON.stringify({ platform: 'facebook' }),
    });

    expect(response.status).toBe(200);
    expect(handlerMocks.cancelBufferedDelivery).not.toHaveBeenCalled();
    expect(handlerMocks.recallMessage).toHaveBeenCalledWith(
      'msg-1',
      'agent-1',
      undefined,
      { deadlineAlreadyEnforced: false }
    );
  });

  it.each([
    ['another agent', { agentSenderId: 'agent-2' }],
    ['a customer', { senderType: 'customer' }],
  ])('refuses an agent recalling a message sent by %s, before any cancel or write', async (_label, overrides) => {
    const response = await recall(overrides);

    expect(response.status).toBe(403);
    expect(handlerMocks.cancelBufferedDelivery).not.toHaveBeenCalled();
    expect(handlerMocks.recallMessage).not.toHaveBeenCalled();
    expect(handlerMocks.updateSet).not.toHaveBeenCalled();
  });

  it('rejects already-recalled messages without mutating the row', async () => {
    const response = await recall({ isRecalled: true });
    const body = await response.json() as { success: boolean; error: string };

    expect(response.status).toBe(400);
    expect(body.error).toBe('Message has already been recalled');
    expect(handlerMocks.cancelBufferedDelivery).not.toHaveBeenCalled();
    expect(handlerMocks.recallMessage).not.toHaveBeenCalled();
    expect(handlerMocks.updateSet).not.toHaveBeenCalled();
  });
});
