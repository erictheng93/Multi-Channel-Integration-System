import { describe, expect, it, vi } from 'vitest';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { alertWebhookFailure } from '@/utils/webhook-alert';

describe('webhook failure alert', () => {
  it('never carries query parameters (they hold customer message text)', async () => {
    const put = vi.fn(async (_key: string, _value: string) => {});
    const lastError = new DrizzleQueryError('insert into "messages" values (?)', ['my secret']).message;

    await alertWebhookFailure({ CACHE: { put } } as never, { platform: 'facebook', failedEvents: 1, totalEvents: 1, lastError });

    expect(put.mock.calls[0]?.[1]).toContain('Failed query');
    expect(put.mock.calls[0]?.[1]).not.toContain('my secret');
  });
});
