import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { multicastLineMessage, pushLineMessage } from '@/utils/line-modules/line-messaging';

const fetchMock = vi.fn<typeof fetch>();
const send = async () => {
  const pending = multicastLineMessage('token', ['U1', 'U2'], [{ type: 'text', text: 'hi' }]);
  await vi.runAllTimersAsync();
  return pending;
};
const retryKeys = () =>
  fetchMock.mock.calls.map(([, init]) => (init?.headers as Record<string, string>)['X-Line-Retry-Key']);

describe('multicastLineMessage retries', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reuses one retry key per batch and treats 409 as already accepted', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockResolvedValueOnce(new Response('{}', { status: 409 }));
    const result = await send();
    expect(result).toMatchObject({ success: true, successCount: 2, failedCount: 0 });
    expect(retryKeys()).toHaveLength(3);
    expect(retryKeys()[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(retryKeys()).size).toBe(1);
  });

  it('retries a rate-limit 429 with the same key', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('{"message":"The API rate limit has been exceeded. Try again later."}', { status: 429 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await send()).toMatchObject({ success: true, successCount: 2 });
    expect(new Set(retryKeys()).size).toBe(1);
  });

  it('gives up on a rate limit that does not clear', async () => {
    fetchMock.mockImplementation(async () => new Response('{"message":"The API rate limit has been exceeded. Try again later."}', { status: 429 }));
    expect(await send()).toMatchObject({ success: false, failedUserIds: ['U1', 'U2'] });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([
    [400, '{}'], [401, '{}'], [429, '{"message":"You have reached your monthly limit."}']
  ])('does not retry a %s %s', async (status, body) => {
    fetchMock.mockResolvedValue(new Response(body, { status }));
    const result = await send();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ success: false, failedUserIds: ['U1', 'U2'] });
  });
});

describe('pushLineMessage retry key', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the key and treats 409 as accepted only when there is one', async () => {
    const push = vi.fn<typeof fetch>(async () => new Response('{}', { status: 409 }));
    vi.stubGlobal('fetch', push);
    await expect(pushLineMessage('token', 'U1', [{ type: 'text', text: 'hi' }], 'key-1')).resolves.toBe(true);
    expect(push.mock.calls[0]?.[1]?.headers).toMatchObject({ 'X-Line-Retry-Key': 'key-1' });
    await expect(pushLineMessage('token', 'U1', [{ type: 'text', text: 'hi' }])).resolves.toBe(false);
  });
});
