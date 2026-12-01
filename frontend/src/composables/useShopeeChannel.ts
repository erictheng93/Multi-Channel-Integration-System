import type { ChannelIntegration } from '@/api/channels'
import { getShopeeAuthorizeUrl, parseConfig } from '@/api/channels'

export type ShopeeAuthStatus = 'active' | 'expiring' | 'revoked' | 'reauth_required'

export const SHOPEE_AUTH_LABELS: Record<ShopeeAuthStatus, string> = {
  active: '已授權',
  expiring: '即將到期',
  revoked: '已取消授權',
  'reauth_required': '需要重新授權'
}

/** Pill tone per status: only a healthy authorization is green */
export const SHOPEE_AUTH_TONES: Record<ShopeeAuthStatus, 'green' | 'orange' | 'red'> = {
  active: 'green',
  expiring: 'orange',
  revoked: 'red',
  'reauth_required': 'red'
}

export interface ShopeeShopInfo {
  shopId: string
  shopName: string
  env: '沙盒' | '正式'
  status: ShopeeAuthStatus
  statusLabel: string
  needsReauth: boolean
}

export function shopeeInfo(channel: ChannelIntegration): ShopeeShopInfo {
  const cfg = parseConfig(channel)
  const raw = String(cfg.authStatus ?? 'reauth_required')
  const status = (raw in SHOPEE_AUTH_LABELS ? raw : 'reauth_required') as ShopeeAuthStatus
  return {
    shopId: cfg.shopId === undefined ? '' : String(cfg.shopId),
    shopName: typeof cfg.shopName === 'string' ? cfg.shopName : '',
    env: cfg.env === 'live' ? '正式' : '沙盒',
    status,
    statusLabel: SHOPEE_AUTH_LABELS[status],
    needsReauth: status !== 'active'
  }
}

/** Open Shopee's authorization page (same tab: Shopee redirects back to /channels?shopee=...). */
export async function startShopeeAuthorization(teamId: number): Promise<void> {
  window.location.assign(await getShopeeAuthorizeUrl(teamId))
}

// Keys are the reason codes sent by src/modules/integrations/handlers/shopee-oauth.ts
const ERROR_REASONS: Record<string, string> = {
  'invalid_state': '授權連結已失效（超過 10 分鐘或已使用過），請重新操作。',
  'missing_code': '蝦皮沒有回傳授權碼，請重新操作。',
  'not_configured': '系統尚未設定蝦皮串接，請聯絡管理員。',
  'env_mismatch': '授權環境與系統設定不符，請重新操作。',
  'token_exchange_failed': '向蝦皮換取授權失敗，請重新操作。',
  'no_shops': '主帳號授權時沒有勾選任何商店，請重新授權並勾選商店。',
  'save_failed': '授權成功但儲存失敗，請重新操作。'
}

/** Notice for the `?shopee=` redirect params, or null when absent */
export function shopeeRedirectNotice(query: Record<string, unknown>): { type: 'success' | 'error'; title: string; description?: string } | null {
  const v = Array.isArray(query.shopee) ? query.shopee[0] : query.shopee
  if (v === 'connected') { return { type: 'success', title: '蝦皮商店已連結' } }
  if (v !== 'error') { return null }
  const reason = Array.isArray(query.reason) ? query.reason[0] : query.reason
  const code = typeof reason === 'string' ? reason : ''
  return { type: 'error', title: '蝦皮授權失敗', description: ERROR_REASONS[code] ?? (code ? `原因代碼：${code}` : '請稍後再試。') }
}
