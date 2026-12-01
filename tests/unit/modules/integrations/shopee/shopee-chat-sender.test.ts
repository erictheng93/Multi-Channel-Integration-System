// Phase 2 agent replies: request shape, image upload, error mapping (docs/specs/shopee-chat-phase-1.md).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { createShopeeDb, createShopeeEnv, jsonResponse } from './shopee-test-env';

vi.mock('@/services/distributed-lock-service', () => ({
  DistributedLockService: class { async withLock<T>(_r: string, fn: () => Promise<T>) { return fn(); } },
}));

const { sendShopeeReply, parseShopeeRecipient } = await import('@/modules/integrations/services/shopee/shopee-chat-sender');
const { encryptShopeeCredentials } = await import('@/modules/integrations/services/shopee/shopee-token-service');
const { SHOPEE_SEND_NOT_ENABLED_ERROR } = await import('@/modules/integrations/services/shopee/shopee-types');

const SHOP = 254500366;
const BUYER = 176517475;
const RECIPIENT = `${SHOP}:${BUYER}`;
let db: Database.Database;
let env: Awaited<ReturnType<typeof createShopeeEnv>>;

async function seed(authStatus = 'active') {
  const creds = await encryptShopeeCredentials(env, { accessToken: 'acc', refreshToken: 'ref', accessExpireAt: Math.floor(Date.now() / 1000) + 3600 });
  db.prepare('INSERT INTO channel_integrations (id, team_id, platform, config, credentials) VALUES (1, 7, ?, ?, ?)')
    .run('shopee', JSON.stringify({ shopId: SHOP, env: 'sandbox', authStatus }), creds);
}
const bodyOf = (init?: RequestInit) => JSON.parse(String(init!.body));

beforeEach(async () => {
  db = createShopeeDb();
  env = await createShopeeEnv(db);
  (env as unknown as { R2_BUCKET: unknown }).R2_BUCKET = {
    get: vi.fn(async (key: string) => (key === 'missing' ? null : { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer })),
  };
});
afterEach(() => vi.unstubAllGlobals());

describe('parseShopeeRecipient', () => {
  it('splits <shop>:<buyer> and rejects anything else', () => {
    expect(parseShopeeRecipient(RECIPIENT)).toEqual({ shopId: SHOP, buyerId: BUYER });
    expect(parseShopeeRecipient('U123')).toBeNull();
  });
});

describe('sendShopeeReply', () => {
  it('sends text to the buyer as a shop-level call and returns the namespaced message id', async () => {
    await seed();
    const fetch = vi.fn(async () => jsonResponse({ request_id: 'req-ok', error: '', response: { message_id: 9001 } }));
    vi.stubGlobal('fetch', fetch);

    const result = await sendShopeeReply(env, RECIPIENT, { text: '您好', images: [], unsupportedFiles: [] });

    expect(result).toEqual({ sent: 1, total: 1, platformMessageId: `shopee:${SHOP}:9001`, requestIds: ['req-ok'] });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.pathname).toBe('/api/v2/sellerchat/send_message');
    expect(u.searchParams.get('shop_id')).toBe(String(SHOP));
    expect(u.searchParams.get('access_token')).toBe('acc');
    expect(bodyOf(init)).toEqual({ to_id: BUYER, message_type: 'text', content: { text: '您好' } });
  });

  it('uploads each image from R2 and sends it by the returned URL', async () => {
    await seed();
    const fetch = vi.fn(async (url: string) =>
      url.includes('upload_image')
        ? jsonResponse({ response: { url: 'https://cf.shopee.tw/file/abc' } })
        : jsonResponse({ response: { message_id: 'm-img' } }));
    vi.stubGlobal('fetch', fetch);

    const result = await sendShopeeReply(env, RECIPIENT, {
      images: [{ r2Key: 'k1', filename: 'a.png', mimeType: 'image/png' }],
      unsupportedFiles: [],
    });

    expect(result).toMatchObject({ sent: 1, total: 1 });
    const upload = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(upload[0]).toContain('/api/v2/sellerchat/upload_image');
    expect((upload[1].body as FormData).get('file')).toBeInstanceOf(Blob);
    expect(bodyOf((fetch.mock.calls[1] as unknown as [string, RequestInit])[1])).toEqual({
      to_id: BUYER, message_type: 'image', content: { image_url: 'https://cf.shopee.tw/file/abc' },
    });
  });

  it('maps a permission error to the not-enabled message and stops sending the rest', async () => {
    await seed();
    const fetch = vi.fn(async () => jsonResponse({ error: 'error_permission', message: 'no permission' }, 403));
    vi.stubGlobal('fetch', fetch);

    const result = await sendShopeeReply(env, RECIPIENT, {
      text: 'hi',
      images: [{ r2Key: 'k1', filename: 'a.png', mimeType: 'image/png' }],
      unsupportedFiles: [],
    });

    expect(result).toMatchObject({ sent: 0, total: 2, error: SHOPEE_SEND_NOT_ENABLED_ERROR });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('treats not_open_market (seen in production before the Chat API grant) as not enabled', async () => {
    await seed();
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'not_open_market', message: '', request_id: 'req-denied' }, 403)));
    const result = await sendShopeeReply(env, RECIPIENT, { text: 'hi', images: [], unsupportedFiles: [] });
    expect(result.error).toBe(SHOPEE_SEND_NOT_ENABLED_ERROR);
    expect(result.requestIds).toEqual(['req-denied']); // kept for Shopee support tickets
  });

  it('sends the text but reports non-image files as unsendable', async () => {
    await seed();
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ response: { message_id: 1 } })));

    const result = await sendShopeeReply(env, RECIPIENT, { text: 'see file', images: [], unsupportedFiles: ['quote.pdf'] });

    expect(result.sent).toBe(1);
    expect(result.total).toBe(2);
    expect(result.error).toContain('只能傳送文字與圖片');
  });

  it('asks for re-authorization without calling Shopee when the shop needs it', async () => {
    await seed('reauth_required');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);

    const result = await sendShopeeReply(env, RECIPIENT, { text: 'hi', images: [], unsupportedFiles: [] });

    expect(result).toMatchObject({ sent: 0, error: '蝦皮商店授權已失效，請到「頻道」頁重新授權' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports a malformed recipient without calling Shopee', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect((await sendShopeeReply(env, 'U123', { text: 'hi', images: [], unsupportedFiles: [] })).error).toBe('蝦皮買家 ID 格式錯誤');
    expect(fetch).not.toHaveBeenCalled();
  });
});
