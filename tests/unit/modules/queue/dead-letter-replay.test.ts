import { Hono, type Context, type Next } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bindings } from '@/types';

const state = vi.hoisted(() => ({ role: 'admin', logActivity: vi.fn() }));

vi.mock('@modules/activities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ActivityService: class { logActivity = state.logActivity; },
}));
vi.mock('@/db/drizzle-factory', () => ({
  createDbClient: () => ({
    select: () => ({ from: () => ({ where: async () => [{ userId: 'U1', name: '王小明' }] }) }),
  }),
}));

import channelHandler from '@/modules/integrations/handlers/channel-handler';

const lineEvent = (type: string, text = '你好') => ({
  type: 'line_webhook_event', enqueuedAt: 0,
  event: { type, source: { userId: 'U1' }, ...(type === 'message' && { message: { id: 'm1', type: 'text', text } }) },
});

const kv = new Map<string, { value: unknown; storedAt: number }>();
const send = vi.fn(async (_payload: unknown) => undefined);
const env = {
  LINE_MESSAGE_QUEUE: { send },
  CACHE: {
    get: async (key: string) => kv.get(key)?.value ?? null,
    delete: async (key: string) => { kv.delete(key); },
    list: async ({ prefix }: { prefix: string }) => ({
      keys: [...kv].filter(([name]) => name.startsWith(prefix)).map(([name, { storedAt }]) => ({ name, metadata: { storedAt } })),
    }),
  },
} as unknown as Bindings;

const call = async (method: 'GET' | 'POST', body?: unknown) => {
  const app = new Hono<{ Bindings: Bindings }>();
  app.use('*', async (c: Context, next: Next) => { c.set('user', { id: 'u', role: state.role, displayName: 'Amy' }); return next(); });
  app.route('/channels', channelHandler);
  const res = await app.request(`/channels/dead-letters${method === 'POST' ? '/replay' : ''}`, {
    method, ...(body !== undefined && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  }, env);
  return { status: res.status, data: ((await res.json()) as { data?: never }).data as unknown };
};

describe('dead letters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.role = 'admin';
    kv.clear();
    kv.set('dlq:line:msg', { value: lineEvent('message'), storedAt: 2000 });
    kv.set('dlq:line:follow', { value: lineEvent('follow'), storedAt: 1000 });
    kv.set('other:key', { value: 'x', storedAt: 0 });
  });

  it('is admin only', async () => {
    state.role = 'agent';
    expect((await call('GET')).status).toBe(403);
    expect((await call('POST', { ids: ['msg'] })).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });

  it('lists the newest first with the customer and a preview', async () => {
    expect((await call('GET')).data).toEqual({
      total: 2,
      items: [
        { id: 'msg', platform: 'line', preview: '你好', customerName: '王小明', replayable: true, storedAt: new Date(2000).toISOString() },
        { id: 'follow', platform: 'line', preview: '加入好友', customerName: '王小明', replayable: false, storedAt: new Date(1000).toISOString() },
      ],
    });
  });

  it('lists a payload it cannot read', async () => {
    kv.set('dlq:line:bad', { value: { type: 'shopee_webhook_event', rawBody: '{', enqueuedAt: 0 }, storedAt: 3000 });
    expect((await call('GET')).data).toMatchObject({ items: [{ id: 'bad', platform: 'shopee', replayable: true }, {}, {}] });
  });

  it('queues a message again marked as replayed, removes the copy and logs it without content', async () => {
    const { data } = await call('POST', { ids: ['msg', 'msg', 'follow', 'gone'] });
    expect(data).toEqual({ replayed: ['msg'], failed: ['follow', 'gone'] });
    expect(send.mock.calls).toEqual([[{ ...lineEvent('message'), replayed: true }]]);
    expect([...kv.keys()]).toEqual(['dlq:line:follow', 'other:key']);
    expect(state.logActivity).toHaveBeenCalledWith(expect.objectContaining({
      action: 'inbound_messages_replay', userId: 'u', details: { count: 1 },
    }));
  });

  it('keeps the copy when the queue refuses it', async () => {
    send.mockRejectedValueOnce(new Error('queue down'));
    expect((await call('POST', { ids: ['msg'] })).data).toEqual({ replayed: [], failed: ['msg'] });
    expect(kv.has('dlq:line:msg')).toBe(true);
    expect(state.logActivity).not.toHaveBeenCalled();
  });

  it.each([undefined, {}, { ids: [] }, { ids: ['../x'] }, { ids: [1] }, { ids: Array(51).fill('a') }])('rejects %j', async (body) => {
    expect((await call('POST', body)).status).toBe(400);
  });
});
