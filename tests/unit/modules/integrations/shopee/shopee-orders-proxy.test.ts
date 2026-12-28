import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { createShopeeDb, createShopeeEnv, jsonResponse } from './shopee-test-env';
import { shopeeSign } from '@/modules/integrations/services/shopee/shopee-api-client';
import { decryptShopeeCredentials, encryptShopeeCredentials } from '@/modules/integrations/services/shopee/shopee-token-service';
import { configureLogger } from '@/utils/logger';

// The real Worker entry, so the route is exercised at its mounted path behind the global middleware.
vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {}, RpcTarget: class {}, env: {} }));
const { default: worker } = await import('@/index');

const SHOP = 254500366;
const SECRET = 'proxy-test-secret';
const TOKEN = 'live-access-token';
const LIST = '/api/v2/order/get_order_list';

let db: Database.Database;
let env: Awaited<ReturnType<typeof createShopeeEnv>> & { SHOPEE_ORDERS_PROXY_SECRET?: string };
let logged: unknown[][];
let waited: Promise<unknown>[];
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

async function seed(accessExpireAt = Math.floor(Date.now() / 1000) + 3600, authStatus = 'active') {
  const creds = await encryptShopeeCredentials(env, { accessToken: TOKEN, refreshToken: 'refresh-token', accessExpireAt });
  db.prepare('INSERT INTO channel_integrations (id, team_id, platform, config, credentials) VALUES (1, 7, ?, ?, ?)')
    .run('shopee', JSON.stringify({ shopId: SHOP, env: 'sandbox', authStatus }), creds);
}

function send(body: unknown, authorization: string | null = `Bearer ${SECRET}`): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authorization !== null) {headers.Authorization = authorization;}
  return Promise.resolve(worker.fetch(
    new Request('https://api.example.test/api/integrations/shopee/orders-proxy', {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    env,
    { waitUntil: (p: Promise<unknown>) => { waited.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext,
  ));
}

async function expectError(res: Response, status: number, error: string, retryable: boolean) {
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error, retryable });
}

beforeEach(async () => {
  db = createShopeeDb();
  env = await createShopeeEnv(db);
  env.SHOPEE_ORDERS_PROXY_SECRET = SECRET;
  // Warnings are not written to the console by default; turn them on so the leak checks see real log lines.
  configureLogger({ environment: 'dev' });
  logged = [];
  waited = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { logged.push(args); });
  }
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => jsonResponse({ error: '', request_id: 'req-1', response: { order_list: [] } }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('POST /api/integrations/shopee/orders-proxy', () => {
  it('is disabled with 503 while the secret is unset, even for a bad body', async () => {
    delete env.SHOPEE_ORDERS_PROXY_SECRET;
    await expectError(await send('not json', null), 503, 'not_configured', false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([null, '', 'Bearer wrong', SECRET, `Basic ${SECRET}`])('rejects Authorization %j with 401 before reading the body', async (auth) => {
    await expectError(await send('not json', auth), 401, 'unauthorized', false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['not json', '[]', '"x"', 'null', { path: LIST, params: [] }, { path: LIST, params: null }, { path: LIST, params: 'a=1' }])(
    'rejects malformed body %j with 400',
    async (body) => {
      await expectError(await send(body), 400, 'invalid_body', false);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    '/api/v2/logistics/ship_order',
    `${LIST}/../../logistics/ship_order`,
    `${LIST}/`,
    `${LIST}?page_size=1`,
    undefined,
  ])('rejects path %s with 403', async (path) => {
    await expectError(await send({ path, params: {} }), 403, 'path_not_allowed', false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['shop_id', 'partner_id', 'access_token', 'timestamp', 'sign'])('rejects the reserved param %s with 400', async (key) => {
    await expectError(await send({ path: LIST, params: { [key]: '1' } }), 400, 'invalid_params', false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([true, null, ['a'], { a: 1 }])('rejects the param value %j with 400', async (value) => {
    await expectError(await send({ path: LIST, params: { page_size: value } }), 400, 'invalid_params', false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('signs a GET for the fixed shop and returns the raw Shopee JSON', async () => {
    await seed();
    const res = await send({ path: LIST, params: { page_size: 100, cursor: 'a&shop_id=1' } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ error: '', request_id: 'req-1', response: { order_list: [] } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(init?.method ?? 'GET').toBe('GET');
    const parsed = new URL(url);
    expect(parsed.pathname).toBe(LIST);
    expect(parsed.searchParams.getAll('shop_id')).toEqual([String(SHOP)]);
    expect(parsed.searchParams.get('page_size')).toBe('100');
    expect(parsed.searchParams.get('cursor')).toBe('a&shop_id=1');
    expect(parsed.searchParams.get('access_token')).toBe(TOKEN);
    const timestamp = parsed.searchParams.get('timestamp');
    expect(parsed.searchParams.get('sign')).toBe(
      await shopeeSign('test-partner-key', `1255141${LIST}${timestamp}${TOKEN}${SHOP}`),
    );
  });

  it.each(['/api/v2/order/get_order_detail', '/api/v2/payment/get_escrow_detail'])('allows %s without params', async (path) => {
    await seed();
    expect((await send({ path })).status).toBe(200);
    expect(new URL(fetchMock.mock.calls[0][0]).pathname).toBe(path);
  });

  it.each([
    ['error_auth', 403, false],
    ['error_param', 200, false],
    ['error_server', 500, true],
    ['http_502', 502, true],
    ['error_busy', 429, true],
    ['error_rate_limit', 200, true],
  ])('maps Shopee %s (HTTP %i) to 502 with retryable %s', async (code, status, retryable) => {
    await seed();
    fetchMock.mockImplementation(async () => jsonResponse({ error: code, message: `secret detail ${TOKEN}`, request_id: 'req-9' }, status));
    await expectError(await send({ path: LIST }), 502, code, retryable);
    expect(JSON.stringify(logged)).toContain('req-9');
  });

  it.each([
    'error_server', 'error_inner', 'error_busy', 'error_system', 'error_network', 'system_busy',
    'error_timeout', 'request_time_out', 'logistics.error_server', 'error_too_many_request',
  ])('treats %s delivered with HTTP 200 as retryable', async (code) => {
    await seed();
    fetchMock.mockImplementation(async () => jsonResponse({ error: code }));
    await expectError(await send({ path: LIST }), 502, code, true);
  });

  it.each([
    'error_auth', 'error_permission', 'error_param', 'error_sign', 'error_not_found',
    'error_timestamp', 'invalid_access_token', 'invalid_acceess_token', 'error_shop',
  ])('treats %s delivered with HTTP 200 as not retryable', async (code) => {
    await seed();
    fetchMock.mockImplementation(async () => jsonResponse({ error: code }));
    await expectError(await send({ path: LIST }), 502, code, false);
  });

  it('maps a network error to a retryable 502 without leaking the URL, token or signature', async () => {
    await seed();
    let sign = '';
    fetchMock.mockImplementation(async (url) => {
      sign = new URL(url).searchParams.get('sign') ?? '';
      throw new Error(`connect failed ${url}`);
    });
    const res = await send({ path: LIST });
    const text = await res.clone().text();
    await expectError(res, 502, 'network_error', true);
    const everything = text + JSON.stringify(logged);
    expect(sign).not.toBe('');
    expect(JSON.stringify(logged)).toContain('network_error');
    for (const secret of [TOKEN, sign, 'test-partner-key', SECRET, 'connect failed', 'shopeemobile', 'test-stable']) {
      expect(everything).not.toContain(secret);
    }
  });

  it('keeps the token refresh and its storage alive through waitUntil when the caller has gone away', async () => {
    await seed(0);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fetchMock.mockImplementationOnce(async () => {
      await gate;
      return jsonResponse({ error: '', access_token: 'new-access', refresh_token: 'new-refresh', expire_in: 14400 });
    });
    const response = send({ path: LIST }); // deliberately not awaited: nobody is listening
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const kept = [...waited];
    expect(kept.length).toBeGreaterThan(0);

    release();
    await Promise.all(kept);
    const row = db.prepare('SELECT credentials FROM channel_integrations WHERE id = 1').get() as { credentials: string };
    expect(await decryptShopeeCredentials(env, row.credentials)).toMatchObject({ accessToken: 'new-access', refreshToken: 'new-refresh' });
    await response;
  });

  it.each([
    ['error_auth', 403, 'reauth_required', false],
    ['error_server', 500, 'error_server', true],
  ])('answers 502 when the refresh fails with %s and hands waitUntil a handled promise', async (code, status, error, retryable) => {
    await seed(0);
    fetchMock.mockImplementation(async () => jsonResponse({ error: code, request_id: 'req-3' }, status));
    await expectError(await send({ path: LIST }), 502, error, retryable);
    expect(waited.length).toBeGreaterThan(0);
    await expect(Promise.all(waited)).resolves.toBeDefined();
  });

  it('maps a shop that needs re-authorization to a non-retryable 502', async () => {
    await seed(undefined, 'reauth_required');
    await expectError(await send({ path: LIST }), 502, 'reauth_required', false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a token lock that cannot be acquired as retryable', async () => {
    await seed(0);
    env.DISTRIBUTED_LOCK = {
      idFromName: () => 'id',
      get: () => ({ fetch: async () => jsonResponse({ error: 'Lock acquisition timeout' }, 409) }),
    } as unknown as DurableObjectNamespace;
    await expectError(await send({ path: LIST }), 502, 'token_unavailable', true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 503 when the Shopee app itself is not configured', async () => {
    await seed();
    delete env.SHOPEE_PARTNER_KEY;
    await expectError(await send({ path: LIST }), 503, 'not_configured', false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never puts the token, signature, partner key, URL or Shopee message in an error response or log', async () => {
    await seed();
    let sign = '';
    fetchMock.mockImplementation(async (url) => {
      sign = new URL(url).searchParams.get('sign') ?? '';
      return jsonResponse({ error: 'error_auth', message: `shopee-message ${url}`, request_id: 'req-2' }, 403);
    });
    const text = await (await send({ path: LIST })).text();
    const everything = text + JSON.stringify(logged);
    expect(sign).not.toBe('');
    expect(JSON.stringify(logged)).toContain('req-2');
    for (const secret of [TOKEN, sign, 'test-partner-key', SECRET, 'shopee-message', 'shopeemobile', 'test-stable']) {
      expect(everything).not.toContain(secret);
    }
  });
});
