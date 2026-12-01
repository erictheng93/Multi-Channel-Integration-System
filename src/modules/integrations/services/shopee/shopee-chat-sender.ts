/**
 * Agent replies to a Shopee buyer (Phase 2). Human-typed replies only: Shopee forbids chatbots and broadcasts,
 * so nothing outside MessageDeliveryService (an agent pressing send) may call this.
 */
import type { Bindings } from '@/types';
import { ShopeeApiError, sendChatMessage, shopeeAppConfig, uploadChatImage, type ShopeeChatMessage } from './shopee-api-client';
import { ShopeeReauthRequiredError, getValidAccessToken } from './shopee-token-service';
import { SHOPEE_SEND_NOT_ENABLED_ERROR, shopeePlatformMessageId } from './shopee-types';

export interface ShopeeReplyImage {
  r2Key: string;
  filename: string;
  mimeType: string;
}

export interface ShopeeReplyInput {
  text?: string;
  images: ShopeeReplyImage[];
  /** Non-image attachments: Shopee chat cannot carry them, each counts as a failed part. */
  unsupportedFiles: string[];
}

export interface ShopeeReplyResult {
  sent: number;
  total: number;
  platformMessageId: string | null;
  error?: string;
  /** Shopee request_id of every SellerChat call made, successful or not (what Shopee support asks for). */
  requestIds: string[];
}

/** customers.platform_user_id for Shopee is `<shopId>:<buyerUserId>` (see shopeePlatformUserId). */
export function parseShopeeRecipient(platformUserId: string): { shopId: number; buyerId: number } | null {
  const m = /^(\d+):(\d+)$/.exec(platformUserId);
  return m ? { shopId: Number(m[1]), buyerId: Number(m[2]) } : null;
}

/** Agent-facing reason; a missing permission or a dead authorization stops the remaining parts. */
function describe(error: unknown): { message: string; fatal: boolean } {
  if (error instanceof ShopeeReauthRequiredError) {
    return { message: '蝦皮商店授權已失效，請到「頻道」頁重新授權', fatal: true };
  }
  if (error instanceof ShopeeApiError) {
    // not_open_market: what production send_message returned on 2026-12-01 before the Chat API was granted.
    if (['error_permission', 'not_open_market'].includes(error.code) || /permission|not (been )?(granted|authori[sz]ed)/i.test(error.detail ?? '')) {
      return { message: SHOPEE_SEND_NOT_ENABLED_ERROR, fatal: true };
    }
    return { message: `蝦皮發送失敗（${error.code}）`, fatal: error.code === 'error_auth' };
  }
  return { message: '蝦皮發送失敗', fatal: false };
}

export async function sendShopeeReply(env: Bindings, platformUserId: string, input: ShopeeReplyInput): Promise<ShopeeReplyResult> {
  const text = input.text?.trim();
  const total = (text ? 1 : 0) + input.images.length + input.unsupportedFiles.length;
  const result: ShopeeReplyResult = { sent: 0, total, platformMessageId: null, requestIds: [] };
  const fail = (message: string) => { result.error ??= message; };

  const recipient = parseShopeeRecipient(platformUserId);
  if (!recipient) {
    fail('蝦皮買家 ID 格式錯誤');
    return result;
  }
  if (input.unsupportedFiles.length > 0) {fail('蝦皮聊聊只能傳送文字與圖片，檔案未送出');}

  let shop: { accessToken: string; shopId: number };
  try {
    shop = { accessToken: await getValidAccessToken(env, recipient.shopId), shopId: recipient.shopId };
  } catch (error) {
    fail(describe(error).message);
    return result;
  }
  const cfg = shopeeAppConfig(env);

  const send = async (message: ShopeeChatMessage): Promise<void> => {
    const { messageId: id, requestId } = await sendChatMessage(cfg, shop, recipient.buyerId, message);
    if (requestId) {result.requestIds.push(requestId);}
    result.sent++;
    // Namespaced like inbound ids so a later echo/sync of this message cannot duplicate it.
    result.platformMessageId ??= id ? shopeePlatformMessageId(recipient.shopId, id) : null;
  };

  const parts: Array<() => Promise<ShopeeChatMessage>> = [];
  if (text) {parts.push(async () => ({ type: 'text', text }));}
  for (const image of input.images) {
    parts.push(async () => {
      const object = await env.R2_BUCKET.get(image.r2Key);
      if (!object) {throw new Error(`attachment missing in R2: ${image.r2Key}`);}
      const blob = new Blob([await object.arrayBuffer()], { type: image.mimeType });
      return { type: 'image', imageUrl: await uploadChatImage(cfg, shop, blob, image.filename, (id) => result.requestIds.push(id)) };
    });
  }

  for (const build of parts) {
    try {
      await send(await build());
    } catch (error) {
      if (error instanceof ShopeeApiError && error.requestId) {result.requestIds.push(error.requestId);}
      const { message, fatal } = describe(error);
      fail(message);
      if (fatal) {break;}
    }
  }
  return result;
}
