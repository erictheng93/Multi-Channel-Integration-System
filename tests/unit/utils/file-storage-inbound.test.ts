import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processLineMediaMessage } from '@/utils/file-storage';
import { InboundMediaTooLargeError } from '@/utils/inbound-media-errors';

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

  it('logs no part of the LINE access token', async () => {
    respond(null, { status: 200 });
    await processLineMediaMessage(env, '1', 'audio');
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('test-tok');
  });

  it('does not store a zero-byte body', async () => {
    respond(null, { status: 200 });
    await expect(processLineMediaMessage(env, '1', 'audio')).resolves.toBeNull();
    expect(put).not.toHaveBeenCalled();
  });
});

describe('inbound media size', () => {
  const MB = 1024 * 1024;

  beforeEach(() => {
    put.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('streams a file above the old 10 MB limit to R2', async () => {
    respond('x', { headers: { 'content-length': String(15 * MB), 'content-type': 'video/mp4' } });
    await expect(processLineMediaMessage(env, '1', 'video')).resolves.toMatchObject({ size: 15 * MB });
    expect((put.mock.calls[0] as unknown[])[1]).toBeInstanceOf(ReadableStream);
  });

  it('reports a permanently too-large file instead of storing it', async () => {
    respond('x', { headers: { 'content-length': String(201 * MB) } });
    await expect(processLineMediaMessage(env, '1', 'video')).rejects.toBeInstanceOf(InboundMediaTooLargeError);
    expect(put).not.toHaveBeenCalled();
  });
});
