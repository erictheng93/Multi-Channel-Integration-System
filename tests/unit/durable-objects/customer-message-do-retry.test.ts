// The send route passes the replaced message to the atomic claim and reports a refused claim as 409.
import { describe, expect, it, vi } from 'vitest';
import type { Bindings } from '@/types';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class DurableObject {
    constructor(protected ctx: DurableObjectState, protected env: unknown) {}
  }
}));

const mocks = vi.hoisted(() => ({
  insert: vi.fn(async () => { throw Object.assign(new Error('This message can no longer be retried'), { status: 409 }); }),
  deliver: vi.fn(),
}));

vi.mock('@/services/message-attachments', () => ({ insertMessageWithAttachments: mocks.insert }));
vi.mock('@/db/drizzle-factory', () => ({
  createDbClient: vi.fn(() => {
    const chain = { from: () => chain, innerJoin: () => chain, where: () => chain, get: async () => undefined };
    return { select: () => chain };
  }),
}));
vi.mock('@/services/recall-window-config', () => ({ getRecallWindowSeconds: async () => 0 }));
vi.mock('@modules/conversations/services/message-delivery-service', () => ({
  MessageDeliveryService: vi.fn(function () { return { deliver: mocks.deliver }; }),
}));

import { CustomerMessageDO } from '@/durable-objects/CustomerMessageDO';

describe('CustomerMessageDO retry', () => {
  it('answers 409 and sends nothing when the failed message was already retried', async () => {
    const response = await new CustomerMessageDO({} as DurableObjectState, { DB: {} } as unknown as Bindings).fetch(
      new Request('https://customer-message-do/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Conversation-Id': 'conv-1',
          'X-Session-Id': 'agent-1',
          'X-Authenticated-User-Id': 'agent-1',
        },
        body: JSON.stringify({ content: 'hello', replacesMessageId: 'old' }),
      })
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ success: false, code: 'MESSAGE_NOT_RETRYABLE' });
    expect((mocks.insert.mock.calls[0] as unknown[])[5]).toBe('old');
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});
