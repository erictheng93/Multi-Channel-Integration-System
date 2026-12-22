import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processLineMediaMessage } from '@/utils/file-storage';

const put = vi.fn(async () => undefined);
const env = {
  LINE_CHANNEL_ACCESS_TOKEN: 'test-token',
  R2_BUCKET: { put },
  STORAGE_PUBLIC_URL: 'https://files.example.com',
} as never;

function respond(body: BodyInit | null, init: ResponseInit = {}) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, init)));
}

describe('inbound media download', () => {
  beforeEach(() => {
    put.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does not store a 202 answer (content still being prepared)', async () => {
    respond('{}', { status: 202 });
    await expect(processLineMediaMessage(env, '1', 'video')).resolves.toBeNull();
    expect(put).not.toHaveBeenCalled();
  });

  it('does not store a zero-byte body', async () => {
    respond(null, { status: 200 });
    await expect(processLineMediaMessage(env, '1', 'audio')).resolves.toBeNull();
    expect(put).not.toHaveBeenCalled();
  });
});
