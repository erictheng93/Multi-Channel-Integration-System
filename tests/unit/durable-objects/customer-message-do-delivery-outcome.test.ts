// B1/E1: the send response must carry what delivery recorded, not the pre-delivery row.
import { describe, expect, it, vi } from 'vitest';
import type { Bindings } from '@/types';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class DurableObject {
    constructor(protected ctx: DurableObjectState, protected env: unknown) {}
  }
}));

const mocks = vi.hoisted(() => ({ readBack: vi.fn() }));

vi.mock('@/db/drizzle-factory', () => ({
  createDbClient: vi.fn(() => {
    let selects = 0;
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      where: () => chain,
      // first read is the platform lookup, the second is the post-delivery read-back
      get: async () => (++selects === 1
        ? { customerId: 'c', platform: 'line', platformUserId: 'u' }
        : mocks.readBack()),
    };
    return {
      select: () => chain,
      insert: () => ({ values: async () => undefined }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    };
  }),
}));
vi.mock('@/services/recall-window-config', () => ({ getRecallWindowSeconds: async () => 0 }));
vi.mock('@modules/conversations/services/message-delivery-service', () => ({
  MessageDeliveryService: vi.fn(function () { return { deliver: async () => undefined }; }),
}));

import { CustomerMessageDO } from '@/durable-objects/CustomerMessageDO';

async function send() {
  const env = {
    DB: {},
    CUSTOMER_CONVERSATION_DO: {
      idFromName: () => 'id',
      get: () => ({ fetch: async () => Response.json({ success: true }) }),
    },
  } as unknown as Bindings;
  const response = await new CustomerMessageDO({} as DurableObjectState, env).fetch(
    new Request('https://customer-message-do/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Conversation-Id': 'conv-1',
        'X-Session-Id': 'agent-1',
        'X-Authenticated-User-Id': 'agent-1',
      },
      body: JSON.stringify({ content: 'hello' }),
    })
  );
  return { status: response.status, body: await response.json() as { success: boolean; message: { deliveryStatus: string } } };
}

describe('CustomerMessageDO delivery outcome', () => {
  it('returns the status delivery recorded', async () => {
    mocks.readBack.mockResolvedValueOnce({ deliveryStatus: 'failed', isSent: false, metadata: '{}' });
    const { body } = await send();
    expect(body.message.deliveryStatus).toBe('failed');
  });

  it('still succeeds when the read-back fails, because the message is stored', async () => {
    mocks.readBack.mockRejectedValueOnce(new Error('D1 unavailable'));
    const { status, body } = await send();
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.message.deliveryStatus).toBe('pending');
  });
});
