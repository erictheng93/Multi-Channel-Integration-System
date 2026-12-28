/**
 * Read-only Shopee orders proxy for the Odoo import script: the access token and partner key never leave MCIS.
 *  POST /orders-proxy  (Bearer SHOPEE_ORDERS_PROXY_SECRET)  { path, params } -> Shopee's raw JSON
 * Errors are { error: <short code>, retryable }; Shopee messages, URLs and tokens are never returned or logged.
 */
import { Hono, type Context } from 'hono';
import type { Bindings } from '@/types';
import { timingSafeEqual } from '@/services/webhook-signature-service';
import { createContextLogger } from '@/utils/logger';
import { ShopeeApiError, getShopResource, shopeeAppConfig, type ShopeeAppConfig } from '../services/shopee/shopee-api-client';
import { ShopeeReauthRequiredError, getValidAccessToken } from '../services/shopee/shopee-token-service';

const log = createContextLogger('ShopeeOrdersProxy');

const SHOP_ID = 254500366;
const ALLOWED_PATHS = new Set([
  '/api/v2/order/get_order_list',
  '/api/v2/order/get_order_detail',
  '/api/v2/payment/get_escrow_detail',
]);
const RESERVED_PARAMS = ['partner_id', 'shop_id', 'access_token', 'timestamp', 'sign'];

type AppContext = Context<{ Bindings: Bindings }>;

const fail = (c: AppContext, status: 400 | 401 | 403 | 502 | 503, error: string, retryable = false): Response =>
  c.json({ error, retryable }, status);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Temporary Shopee trouble, which it may report with HTTP 200. Whole words only, so error_timestamp is not a timeout. */
const TRANSIENT_CODE = /rate_?limit|too_many|(?:^|[._])(?:server|busy|inner|system|network|time_?out)(?:$|[._])/i;

/** Network, 5xx and temporary codes clear by themselves; every other Shopee answer (auth gone included) will repeat. */
const isTransient = ({ status, code }: ShopeeApiError): boolean =>
  status === 0 || status === 429 || status >= 500 || TRANSIENT_CODE.test(code);

export const shopeeOrdersProxyRouter = new Hono<{ Bindings: Bindings }>();

shopeeOrdersProxyRouter.post('/orders-proxy', async (c) => {
  const secret = c.env.SHOPEE_ORDERS_PROXY_SECRET;
  if (!secret) {return fail(c, 503, 'not_configured');}
  if (!timingSafeEqual(c.req.header('Authorization') ?? '', `Bearer ${secret}`)) {return fail(c, 401, 'unauthorized');}

  const body: unknown = await c.req.json().catch(() => undefined);
  if (!isObject(body)) {return fail(c, 400, 'invalid_body');}
  const { path, params = {} } = body;
  if (!isObject(params)) {return fail(c, 400, 'invalid_body');}
  if (typeof path !== 'string' || !ALLOWED_PATHS.has(path)) {return fail(c, 403, 'path_not_allowed');}

  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (RESERVED_PARAMS.includes(key) || (typeof value !== 'string' && typeof value !== 'number')) {
      return fail(c, 400, 'invalid_params');
    }
    query[key] = String(value);
  }

  let app: ShopeeAppConfig;
  try {
    app = shopeeAppConfig(c.env);
  } catch {
    return fail(c, 503, 'not_configured');
  }

  try {
    const token = getValidAccessToken(c.env, SHOP_ID);
    // A refresh rotates the refresh token: it must be stored even if the caller disconnects, or the shop loses auth.
    // The catch only keeps this second branch handled; the await below still reports the failure.
    c.executionCtx.waitUntil(token.catch(() => {}));
    const accessToken = await token;
    return c.json(await getShopResource(app, { accessToken, shopId: SHOP_ID }, path, query));
  } catch (error) {
    if (error instanceof ShopeeReauthRequiredError) {
      log.warn('Shopee orders proxy: shop needs re-authorization', { path });
      return fail(c, 502, 'reauth_required');
    }
    if (error instanceof ShopeeApiError) {
      log.warn('Shopee orders proxy call failed', { path, code: error.code, status: error.status, requestId: error.requestId });
      return fail(c, 502, error.code, isTransient(error));
    }
    // Anything else happened while getting the token (refresh lock, D1); the next run can try again.
    log.warn('Shopee orders proxy could not get a token', { path, name: error instanceof Error ? error.name : 'unknown' });
    return fail(c, 502, 'token_unavailable', true);
  }
});
