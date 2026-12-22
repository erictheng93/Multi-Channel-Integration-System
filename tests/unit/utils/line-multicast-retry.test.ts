import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { multicastLineMessage } from '@/utils/line-modules/line-messaging';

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

  it.each([400, 401, 429])('does not retry a %s', async (status) => {
    fetchMock.mockResolvedValue(new Response('{}', { status }));
    const result = await send();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ success: false, failedUserIds: ['U1', 'U2'] });
  });
});
