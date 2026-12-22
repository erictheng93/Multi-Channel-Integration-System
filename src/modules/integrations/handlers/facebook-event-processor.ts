// src/modules/integrations/handlers/facebook-event-processor.ts
// Facebook event processing logic extracted from webhook.ts (Phase 4 refactoring)
// Contains: processFacebookMessage

import type { Bindings, FacebookMessaging, FacebookMediaData } from '@/types';
import { ActivityService } from '@modules/activities';
import { WebSocketBroadcastService } from '@/services/websocket-broadcast-service';
import { createContextLogger } from '@/utils/logger';

import { findOrCreateConversation, isDuplicateMessage, notifyNewConversation, saveMessage } from '../services/webhook-conversation-service';
import { processFacebookMedia } from '../services/webhook-media-service';
import { announceMediaStored } from '../services/media-update-notifier';
import { nowMs } from '@/utils/timestamp';
import { findOrCreateCustomer, triggerBackgroundSyncIfNeeded } from '../services/webhook-customer-service';
import type { DeferFn } from './webhook';

const log = createContextLogger('Webhook');

// 安全日誌記錄函數
function logSecurely(platform: string, userId: string, messageLength: number) {
  log.info('Processed message', { platform, userId: userId.slice(0, 8) + '...', messageLength });
}

// 處理 Facebook 訊息
const STORED_ATTACHMENT_TYPES = new Set(['image', 'video', 'audio', 'file']);

export async function processFacebookMessage(env: Bindings, messaging: FacebookMessaging, defer: DeferFn = () => {}) {
  const userId = messaging.sender.id;
  const message = messaging.message;
  // Messenger can echo our own send before the delivery receipt has been persisted.
  if (message?.is_echo) return

  if (!message) {
    log.warn('Facebook Message: No message in messaging event');
    return;
  }

  try {
    // EARLY DEDUPE: Skip ALL processing for redelivered messages.
    // Same rationale as LINE handler: redeliveries with the same platform
    // message ID should not run customer/conversation side effects. The
    // conversation timestamp is advanced only after saveMessage() inserts a row.
    // See line-message-handler.ts for the 2026-04-24 incident details.
    if (message.mid && await isDuplicateMessage(env, message.mid, 'facebook')) {
      log.info('Facebook Webhook: Duplicate message, skipping all processing', {
        platformMessageId: message.mid,
      });
      return;
    }

    // 解析訊息內容和類型
    let messageContent = '';
    let messageType = 'text';
    let mediaData: FacebookMediaData | null = null;

    if (message.text) {
      messageContent = message.text;
      messageType = 'text';
    } else if (message.attachments && message.attachments.length > 0) {
      const attachment = message.attachments[0];
      if (!attachment) return;

      switch (attachment.type) {
        case 'image':
          messageContent = '[圖片]';
          messageType = 'image';
          mediaData = {
            url: attachment.payload.url || '',
            type: 'image'
          };
          break;
        case 'video':
          messageContent = '[影片]';
          messageType = 'video';
          mediaData = {
            url: attachment.payload.url || '',
            type: 'video'
          };
          break;
        case 'audio':
          messageContent = '[語音]';
          messageType = 'audio';
          mediaData = {
            url: attachment.payload.url || '',
            type: 'audio'
          };
          break;
        case 'file':
          messageContent = `[檔案] ${attachment.payload.title || 'Unknown file'}`;
          messageType = 'file';
          mediaData = {
            url: attachment.payload.url || '',
            title: attachment.payload.title || '',
            type: 'file'
          };
          break;
        case 'location':
          messageContent = `[位置] ${attachment.payload.title || 'Location'}`;
          messageType = 'location';
          mediaData = {
            coordinates: attachment.payload.coordinates || { lat: 0, long: 0 },
            title: attachment.payload.title || '',
            url: attachment.payload.url || '',
            type: 'location'
          };
          break;
        default:
          messageContent = `[${attachment.type}]`;
          messageType = attachment.type;
          mediaData = {
            url: attachment.payload?.url || '',
            type: attachment.type
          };
          break;
      }
    } else {
      messageContent = '[Unknown message]';
    }

    // Query or create customer (consolidated service with lock + deletedAt filter)
    const user = await findOrCreateCustomer(env, userId, 'facebook');

    if (!user) {
      // Throw, as LINE does: the webhook answers 500 and Facebook redelivers
      throw new Error('Failed to find or create Facebook user');
    }

    // Trigger background profile sync if stale (fire-and-forget with retry)
    triggerBackgroundSyncIfNeeded(env, userId, 'facebook');

    // 查詢或建立對話
    // (Dedupe already happened at the top of this try block — see EARLY DEDUPE.)
    const conversation = await findOrCreateConversation(env, user.id, 'facebook', {
      messageContent: messageContent.substring(0, 100),
      customerDisplayName: user.displayName || 'Facebook User'
    });

    // 儲存訊息
    const saved: { duplicate?: boolean } = {};
    const messageId = await saveMessage(
      env,
      conversation!.id,
      user.id,
      messageContent,
      messageType,
      message.mid || null,
      user.displayName || null,
      mediaData,
      'facebook',
      saved
    );

    // Notify only once the first message is stored, so agents never see an alert for an empty conversation.
    // A redelivery that lost the insert race must not notify a second time.
    if (!saved.duplicate) {
      await notifyNewConversation(env, conversation, messageId, 'facebook', {
        messageContent: messageContent.substring(0, 100),
        customerDisplayName: user.displayName || 'Facebook User'
      });
    }

    // =================== DEFERRED: Non-critical tasks via waitUntil ===================
    const convId = conversation!.id;
    const convTeamId = conversation!.assignedTeamId;
    const customerId = user.id;

    // A. WebSocket broadcast (without file_attachments)
    defer((async () => {
      try {
        const broadcastService = new WebSocketBroadcastService(env);
        await broadcastService.broadcastNewMessage({
          conversationId: convId,
          message: {
            id: messageId,
            content: messageContent,
            messageType: messageType,
            senderType: 'customer',
            senderId: String(customerId),
            platform: 'facebook',
            timestamp: nowMs(),
            deliveryStatus: 'delivered',
          },
          source: 'webhook',
          teamId: convTeamId ?? undefined
        });
      } catch (err) {
        log.warn('Facebook Webhook: Deferred broadcast failed', { error: err instanceof Error ? err.message : String(err) });
      }
    })());

    // B+C. Media processing + follow-up message_updated broadcast
    // Every file of the message; a redelivery that lost the insert race leaves them to the winner.
    // Only types Facebook hosts itself: a shared link (fallback, template) carries a URL chosen by the sender.
    const files = (message.attachments ?? []).filter(a => STORED_ATTACHMENT_TYPES.has(a.type) && a.payload?.url);
    if (files.length > 0 && !saved.duplicate) {
      const fbMid = message.mid || messageId;
      defer((async () => {
        try {
          const stored: unknown[] = [];
          for (const [index, file] of files.entries()) {
            const suffix = index > 0 ? `_${index}` : '';
            const row = await processFacebookMedia(env, messageId, file.payload.url || '', file.type, `${fbMid}${suffix}`, file.payload.title);
            if (row) {stored.push(row);}
          }
          if (stored.length > 0) {
            await announceMediaStored(env, new WebSocketBroadcastService(env), convId, messageId, stored);
          }
        } catch (err) {
          log.warn('Facebook Webhook: Deferred media processing failed', { error: err instanceof Error ? err.message : String(err) });
        }
      })());
    }

    // E. Activity logging
    defer((async () => {
      try {
        const activityService = new ActivityService(env.DB);
        await activityService.logActivity({
          userId: 'system',
          userName: 'Webhook Handler',
          userRole: 'system',
          action: 'message_received',
          resourceType: 'conversation',
          resourceId: String(convId),
          details: {
            conversationId: convId,
            customerId,
            platform: 'facebook',
            messageType: messageType,
            messageId: messageId,
            content: messageContent.substring(0, 100)
          }
        });
      } catch (err) {
        log.warn('Facebook Webhook: Deferred activity logging failed', { error: err instanceof Error ? err.message : String(err) });
      }
    })());

    // F. Notifications: no per-message "new conversation" notification. It used to fire for every
    // message of a team-assigned conversation (never for a new one, which has no team yet), costing
    // one notification row and one UserConnection request per target user per message.

    logSecurely('Facebook', userId, messageContent.length);
  } catch (error) {
    log.error('Error processing Facebook message', {
      error: error instanceof Error ? error.message : 'Unknown error',
      userIdPrefix: userId.slice(0, 8),
      messageType: messaging.message?.attachments?.[0]?.type || 'text'
    });
    throw error;
  }
}
