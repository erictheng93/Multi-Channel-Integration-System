// Message Delivery Service
// 共用出站投遞層：從 D1 讀取訊息與附件，推送至平台（LINE），更新狀態並廣播。
// 供兩條路徑共用：
//   1. 立即發送（conversation-messages.ts 的 waitUntil 背景發送）
//   2. 撤回窗口到期派送（DelayedMessageScheduler DO 的 alarm 回呼）
// 邏輯自 MessageService.processBackgroundSending 抽出；所有資料以 D1 為準
// （不依賴 request 物件），DO alarm 才能以 messageId 單獨觸發投遞。

import { createDbClient, type Database } from '@/db/drizzle-factory';
import { and, eq, gt, isNotNull, inArray } from 'drizzle-orm';
import { messages, conversations, customers, fileAttachments } from '@/db/schema';
import type { Bindings } from '@/types';
import { sendShopeeReply } from '@/modules/integrations/services/shopee/shopee-chat-sender';
import { FacebookIntegrationService } from '@/modules/integrations/services/facebook-integration-service'
import type { LineReplyMessage } from '@/types';
import { WebSocketBroadcastService } from '@/services/websocket-broadcast-service';
import { nowISO, nowMs } from '@/utils/timestamp';
import { stampFirstResponse } from './first-response';
import { broadcastWaitMarker } from '@/services/wait-marker';
import { createContextLogger } from '@/utils/logger';
import { getSignedFileUrl, PERSISTENT_ATTACHMENT_URL_TTL_SECONDS } from '@/utils/file-url';
import { LINE_PREVIEW_IMAGE_MAX_BYTES, LINE_REPLY_TOKEN_SAFE_WINDOW_MS } from '@/constants/limits';

const log = createContextLogger('MessageDeliveryService');

const STATUS_WRITE_ATTEMPTS = 3;

/** Bounded retry for the D1 writes that must not be lost to one transient error. */
export async function retryWrite<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (error) {
      if (attempt >= STATUS_WRITE_ATTEMPTS) throw error;
      await new Promise(resolve => setTimeout(resolve, 200 * attempt));
    }
  }
}

/**
 * X-Line-Retry-Key for one push batch: the same for every run of the same message, so a rerun
 * after an interrupted delivery gets 409 from LINE instead of delivering twice.
 */
async function lineRetryKey(messageId: string, batch: number): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${messageId}:${batch}`));
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

type MessageRow = typeof messages.$inferSelect;

type DeliveryOutcome = {
  isSent: boolean;
  deliveryStatus: 'sent' | 'failed' | 'partial';
  platformMessageId: string | null;
  error?: string;
  /** Extra keys merged into the stored metadata */
  metadata?: Record<string, unknown>;
};

function parseMetadata(row: MessageRow): Record<string, unknown> {
  if (!row.metadata) return {};
  try {
    return JSON.parse(row.metadata) as Record<string, unknown>;
  } catch {
    log.warn('Failed to parse stored message metadata', { messageId: row.id });
    return {};
  }
}

type CustomerConversationMessageUpdate = {
  file_attachments?: unknown[];
  deliveryStatus?: 'sent' | 'failed' | 'partial';
  isSent?: boolean;
  platformMessageId?: string | null;
  timestamp?: string;
  error?: string;
};

export class MessageDeliveryService {
  private db: Database;
  private bindings: Bindings;

  constructor(bindings: Bindings) {
    this.db = createDbClient(bindings.DB);
    this.bindings = bindings;
  }

  /**
   * Claim the conversation's unused LINE replyToken with a compare-and-swap: read the fresh token,
   * then clear it only if it is still that token. Exactly one concurrent delivery wins the clear,
   * so a single-use token is never handed out twice. (UPDATE ... RETURNING cannot do this alone:
   * SQLite returns the post-update value, which is the NULL just written.)
   * Returns null when there is no token, it is outside the safe window, or the claim is lost or fails.
   */
  private async claimLineReplyToken(conversationId: string): Promise<string | null> {
    try {
      const row = await this.db
        .select({ token: conversations.lineReplyToken })
        .from(conversations)
        .where(and(
          eq(conversations.id, conversationId),
          isNotNull(conversations.lineReplyToken),
          gt(conversations.lineReplyTokenReceivedAt, nowMs() - LINE_REPLY_TOKEN_SAFE_WINDOW_MS)
        ))
        .get();
      if (!row?.token) return null;

      const claimed = await this.db
        .update(conversations)
        .set({ lineReplyToken: null, lineReplyTokenReceivedAt: null })
        .where(and(eq(conversations.id, conversationId), eq(conversations.lineReplyToken, row.token)))
        .returning({ id: conversations.id });
      return claimed.length > 0 ? row.token : null;
    } catch (error) {
      log.warn('Failed to claim LINE replyToken, using Push API', {
        conversationId,
        error: error instanceof Error ? error.message : String(error)
      });
      return null;
    }
  }

  /**
   * Deliver a persisted outbound message to its platform.
   *
   * Idempotent by message state: skips when the message is already sent or
   * recalled, so a racing recall or a duplicate alarm can never double-send.
   *
   * With throwIfUnsent (a caller that retries), an error before any platform call is thrown
   * and the row is left as it is. Otherwise, and always after a platform call, it never throws.
   */
  async deliver(messageId: string, options: { throwIfUnsent?: boolean } = {}): Promise<void> {
    let row: MessageRow | undefined;
    let platformAttempted = false;

    try {
      log.info('Starting delivery', { messageId });

      // Load message row (single source of truth for content/attachments)
      const msg = await this.db
        .select()
        .from(messages)
        .where(eq(messages.id, messageId))
        .get();

      if (!msg) {
        log.error('Message not found for delivery', { messageId });
        return;
      }

      row = msg;

      // Idempotency guard: a recalled message must never reach the platform;
      // an already-sent message must never be sent twice.
      if (msg.isRecalled || msg.isSent) {
        log.info('Delivery skipped', {
          messageId,
          isRecalled: msg.isRecalled,
          isSent: msg.isSent
        });
        return;
      }

      const [conversationData] = await this.db
        .select({
          conversation: conversations,
          customer: customers
        })
        .from(conversations)
        .leftJoin(customers, eq(conversations.customerId, customers.id))
        .where(eq(conversations.id, msg.conversationId))
        .limit(1);

      if (!conversationData?.customer) {
        throw new Error('Customer not found for delivery');
      }
      const { customer } = conversationData;

      // Stored metadata carries the client metadata plus platform info and
      // the attachment ids requested at send time (createPendingMessage).
      const storedMetadata = parseMetadata(msg);
      const attachmentIds: string[] = Array.isArray(storedMetadata.attachmentIds)
        ? storedMetadata.attachmentIds.filter((v): v is string => typeof v === 'string')
        : [];

      const content = msg.content;
      const isFileOnlyContent = !!content && (
        /^Sent a file:\s*.+$/i.test(content) || /^Sent \d+ files$/i.test(content) ||
        /^\[(?:檔案|圖片)\]\s*.+$/.test(content) || /^📎\s*.+$/.test(content)
      )

      let isSent = false;
      let deliveryStatus: 'sent' | 'failed' | 'partial' = 'failed';
      let platformMessageId: string | null = null;
      let errorMessage: string | undefined;
      let lineDeliveryMethod: 'reply' | 'push' | 'reply_fallback_push' | undefined;
      let shopeeRequestIds: string[] = [];

      // LINE Sending Logic
      if (customer.platform === 'line' && customer.platformUserId) {
        try {
          const { pushLineMessage, sendLineReply, createTextMessage, createImageMessage, createFileFlexMessage } = await import('@/utils/line');
          const lineMessages: LineReplyMessage[] = [];

          const hasAttachments = attachmentIds.length > 0;

          // 詳細日誌：追蹤附件處理
          log.debug('Attachment check', {
            hasAttachments,
            attachmentIds,
            attachmentCount: attachmentIds.length,
            content: content?.substring(0, 50),
            isFileOnlyContent
          });

          if (content && content.trim() && !isFileOnlyContent) {
            lineMessages.push(createTextMessage(content));
          } else if (content && isFileOnlyContent && !hasAttachments) {
            lineMessages.push(createTextMessage(content));
          }

          if (attachmentIds.length > 0) {
            log.debug('Querying attachments', { count: attachmentIds.length, attachmentIds });

            const attachmentsData = await this.db
              .select()
              .from(fileAttachments)
              .where(inArray(fileAttachments.id, attachmentIds));

            log.debug('Query result', { found: attachmentsData.length });

            // 關鍵驗證：檢查是否找到所有附件
            if (attachmentsData.length === 0) {
              log.error('CRITICAL: No attachments found in database', {
                requestedIds: attachmentIds,
                conversationId: msg.conversationId,
                messageId
              });
              errorMessage = `附件未找到: 請求了 ${attachmentIds.length} 個附件但資料庫中未找到任何記錄`;
            } else if (attachmentsData.length < attachmentIds.length) {
              log.warn('Partial attachments found', {
                requested: attachmentIds.length,
                found: attachmentsData.length,
                foundIds: attachmentsData.map(a => a.id),
                missingIds: attachmentIds.filter(id => !attachmentsData.some(a => a.id === id))
              });
            }

            let processedCount = 0;
            let skippedCount = 0;

            for (const attachment of attachmentsData) {
              let fileUrl = attachment.fileUrl;
              if (attachment.r2Key) {
                try {
                  // LINE messages are immutable, so the baked-in URL must outlive
                  // the 24h default or the Flex button dies after a day.
                  fileUrl = await getSignedFileUrl(
                    this.bindings,
                    attachment.r2Key,
                    PERSISTENT_ATTACHMENT_URL_TTL_SECONDS
                  );
                } catch (error) {
                  log.warn('Failed to sign attachment URL for send, fallback to stored value', {
                    attachmentId: attachment.id,
                    r2Key: attachment.r2Key,
                    error: error instanceof Error ? error.message : String(error)
                  });
                }
              }
              log.debug('Processing attachment', {
                id: attachment.id,
                filename: attachment.filename,
                mimeType: attachment.mimeType,
                fileUrl: fileUrl ? fileUrl.substring(0, 80) + '...' : 'NULL',
                hasFileUrl: !!fileUrl
              });

              if (fileUrl) {
                if (attachment.mimeType?.startsWith('image/')) {
                  // Use native LINE image message (直接顯示圖片，可儲存/分享)
                  // The original doubles as previewImageUrl (LINE caps it at 1MB). Real-device
                  // tests (issue #61) did not reproduce broken previews; keep a trail if one is reported.
                  if ((attachment.fileSize ?? 0) > LINE_PREVIEW_IMAGE_MAX_BYTES) {
                    log.warn('Image over 1MB sent as its own previewImageUrl', {
                      attachmentId: attachment.id,
                      fileSize: attachment.fileSize,
                      messageId
                    });
                  }
                  lineMessages.push(createImageMessage(fileUrl));
                  log.debug('Added image message', { filename: attachment.filename });
                } else {
                  // Use Flex Message card for files (PDF, Word, Excel, etc.)
                  const flexMessage = createFileFlexMessage(
                    fileUrl,
                    attachment.filename || 'File',
                    attachment.mimeType || '',
                    attachment.fileSize || 0
                  );
                  lineMessages.push(flexMessage);
                  log.debug('Added file flex message', { filename: attachment.filename });
                }
                processedCount++;
              } else {
                log.error('Skipping attachment with NULL fileUrl', {
                  id: attachment.id,
                  filename: attachment.filename,
                  r2Key: attachment.r2Key
                });
                skippedCount++;
              }
            }

            log.debug('Attachment processing summary', {
              total: attachmentsData.length,
              processed: processedCount,
              skipped: skippedCount,
              lineMessagesCount: lineMessages.length
            });

            // 如果有附件但都沒有有效的 fileUrl，記錄錯誤
            if (attachmentsData.length > 0 && processedCount === 0) {
              errorMessage = `所有附件都缺少有效的 fileUrl (${skippedCount} 個附件被跳過)`;
              log.error('All attachments skipped due to missing fileUrl', { skippedCount });
            }
          }

          log.debug('Final lineMessages count', { count: lineMessages.length });

          if (lineMessages.length > 0) {
            // FIX: LINE API 每次最多只能發送 5 則訊息，需要分批發送
            const LINE_MESSAGE_LIMIT = 5;
            const totalMessages = lineMessages.length;
            const batches = Math.ceil(totalMessages / LINE_MESSAGE_LIMIT);

            log.info('Sending messages in batches', { totalMessages, batches });

            // Free Reply API for the first batch when a fresh replyToken exists; Push for the rest.
            const replyToken = await this.claimLineReplyToken(msg.conversationId);
            let replyBatchStatus: 'none' | 'reply' | 'reply_fallback_push' = 'none';

            let allBatchesSuccessful = true;
            let successfulBatches = 0;
            let failedBatches = 0;

            for (let i = 0; i < totalMessages; i += LINE_MESSAGE_LIMIT) {
              const batch = lineMessages.slice(i, i + LINE_MESSAGE_LIMIT);
              const batchNumber = Math.floor(i / LINE_MESSAGE_LIMIT) + 1;

              log.debug('Sending batch', { batchNumber, batches, batchSize: batch.length });

              let sendSuccess = false;
              const retryKey = await lineRetryKey(messageId, batchNumber);
              platformAttempted = true;
              if (i === 0 && replyToken) {
                sendSuccess = await sendLineReply(this.bindings.LINE_CHANNEL_ACCESS_TOKEN, replyToken, batch);
                replyBatchStatus = sendSuccess ? 'reply' : 'reply_fallback_push';
              }
              if (!sendSuccess) {
                // Push when there is no token, or when Reply failed (nothing was delivered, so no duplicate)
                sendSuccess = await pushLineMessage(
                  this.bindings.LINE_CHANNEL_ACCESS_TOKEN,
                  customer.platformUserId,
                  batch,
                  retryKey
                );
              }

              if (sendSuccess) {
                successfulBatches++;
                log.debug('Batch sent successfully', { batchNumber, batches });
              } else {
                allBatchesSuccessful = false;
                failedBatches++;
                log.error('Batch failed', { batchNumber, batches });
              }

              // 如果有多個批次，稍微延遲以避免 LINE API rate limiting
              if (i + LINE_MESSAGE_LIMIT < totalMessages) {
                await new Promise(resolve => setTimeout(resolve, 100));
              }
            }

            lineDeliveryMethod = replyBatchStatus === 'none' ? 'push' : replyBatchStatus;
            log.info('LINE delivery method', { messageId, lineDeliveryMethod });

            if (allBatchesSuccessful) {
              platformMessageId = `line_${nowMs()}`;
              isSent = true;
              deliveryStatus = 'sent';
              log.info('All batches sent successfully', { batches, totalMessages });
            } else if (successfulBatches > 0) {
              // 部分成功
              platformMessageId = `line_${nowMs()}_partial`;
              isSent = true;
              deliveryStatus = 'partial';
              errorMessage = `部分發送成功: ${successfulBatches}/${batches} 批次成功`;
              log.warn('Partial success', { successfulBatches, batches });
            } else {
              errorMessage = 'LINE API returned failure for all batches';
              log.error('All batches failed', { batches, failedBatches });
            }
          } else if (hasAttachments) {
            // 有附件但最終沒有消息要發送 - 這是一個問題
            errorMessage = errorMessage || '有附件但無法生成 LINE 消息（可能是附件查詢或 fileUrl 問題）';
            log.error('Has attachments but no LINE messages generated', {
              attachmentIds,
              errorMessage
            });
          }
        } catch (lineError) {
          if (!platformAttempted) throw lineError;
          errorMessage = lineError instanceof Error ? lineError.message : 'LINE API error';
          log.error('LINE API error', {}, lineError instanceof Error ? lineError : String(lineError));
        }
      } else if (customer.platform === 'facebook' && customer.platformUserId) {
        const recipient = customer.platformUserId
        const facebook = new FacebookIntegrationService(
          this.bindings.FACEBOOK_PAGE_ACCESS_TOKEN || this.bindings.FB_PAGE_ACCESS_TOKEN
        )
        try {
          if (content?.trim() && !(attachmentIds.length && isFileOnlyContent)) {
            platformAttempted = true
            platformMessageId = (await facebook.sendMessage(recipient, content)).messageId
          }
          if (attachmentIds.length) {
            const files = await this.db.select().from(fileAttachments)
              .where(eq(fileAttachments.messageId, messageId))
            const byId = new Map(files.map(file => [file.id, file]))
            for (const id of attachmentIds) {
              const file = byId.get(id)
              const url = file?.r2Key ? await getSignedFileUrl(this.bindings, file.r2Key) : file?.fileUrl
              if (!file || !url) {
                errorMessage = 'Facebook 附件未找到或缺少可用連結'
                continue
              }
              const media = file.mimeType?.split('/')[0]
              const type = media === 'image' || media === 'audio' || media === 'video' ? media : 'file'
              platformAttempted = true
              const result = await facebook.sendMessage(recipient, {
                recipient: { id: recipient },
                message: { attachment: { type, payload: { url } } },
              })
              platformMessageId ??= result.messageId
            }
          }
        } catch (error) {
          if (!platformAttempted) throw error
          errorMessage = error instanceof Error ? error.message : 'Facebook Send API failed'
        }
        isSent = platformMessageId !== null
        deliveryStatus = !isSent ? 'failed' : errorMessage ? 'partial' : 'sent'
        if (!isSent) errorMessage ??= 'Facebook 訊息沒有可傳送的內容'
      } else if (customer.platform === 'shopee' && customer.platformUserId) {
        // Until the Chat API is granted Shopee answers with a permission error, shown as SHOPEE_SEND_NOT_ENABLED_ERROR.
        const attachmentsData = attachmentIds.length > 0
          ? await this.db.select().from(fileAttachments).where(inArray(fileAttachments.id, attachmentIds))
          : [];
        // Same "file-only caption" rule as LINE: a caption that only names the attachment is not sent as text.
        platformAttempted = true;
        const result = await sendShopeeReply(this.bindings, customer.platformUserId, {
          text: isFileOnlyContent && attachmentsData.length > 0 ? undefined : content ?? undefined,
          images: attachmentsData
            .filter(a => a.mimeType?.startsWith('image/'))
            .map(a => ({ r2Key: a.r2Key, filename: a.filename, mimeType: a.mimeType })),
          unsupportedFiles: attachmentsData.filter(a => !a.mimeType?.startsWith('image/')).map(a => a.filename),
        });
        if (attachmentsData.length < attachmentIds.length) {
          result.error ??= `附件未找到: 請求了 ${attachmentIds.length} 個附件，找到 ${attachmentsData.length} 個`;
        }
        isSent = result.sent > 0;
        deliveryStatus = result.sent === 0 ? 'failed' : result.sent < result.total || result.error ? 'partial' : 'sent';
        platformMessageId = isSent ? (result.platformMessageId ?? `shopee_${nowMs()}`) : null;
        errorMessage = result.error;
        shopeeRequestIds = result.requestIds;
        // request_id is what Shopee support asks for; log it on success too.
        log.info('Shopee send result', { messageId, sent: result.sent, total: result.total, errorMessage, requestIds: shopeeRequestIds });
      } else {
        errorMessage = `尚未支援發送到此平台（${customer.platform}）`;
        log.warn('No outbound sender for platform', { messageId, platform: customer.platform });
      }

      const written = await this.recordOutcome(msg, {
        isSent,
        deliveryStatus,
        platformMessageId,
        error: errorMessage,
        metadata: {
          ...(lineDeliveryMethod && { lineDeliveryMethod }),
          ...(shopeeRequestIds.length > 0 && { shopeeRequestIds })
        }
      });
      // Nothing was sent and nothing recorded: let a retrying caller come back.
      if (!written && !platformAttempted && options.throwIfUnsent) throw new Error('Delivery outcome not recorded');

    } catch (error) {
      log.error('Delivery failed', { messageId }, error instanceof Error ? error : String(error));
      if (options.throwIfUnsent && !platformAttempted) throw error;
      await this.markFailed(messageId, error instanceof Error ? error.message : String(error), row);
    }
  }

  /**
   * Mark an undelivered message failed (visible and resendable) and broadcast it. Never throws.
   * Returns false when the row could not be written.
   */
  async markFailed(messageId: string, reason: string, known?: MessageRow): Promise<boolean> {
    try {
      const row = known ?? await retryWrite(async () =>
        this.db.select().from(messages).where(eq(messages.id, messageId)).get());
      if (!row || row.isSent || row.isRecalled) return true;
      return await this.recordOutcome(row, {
        isSent: false,
        deliveryStatus: 'failed',
        platformMessageId: null,
        error: reason
      });
    } catch (error) {
      log.error('Failed to persist delivery failure status', { messageId }, error instanceof Error ? error : String(error));
      return false;
    }
  }

  /**
   * Persist and broadcast what really happened. Never throws: a failed write is retried a few
   * times, and an accepted message is never rewritten as failed. Returns false if nothing was written.
   */
  private async recordOutcome(row: MessageRow, outcome: DeliveryOutcome): Promise<boolean> {
    const messageId = row.id;
    const { isSent, deliveryStatus, platformMessageId, error: errorMessage } = outcome;

    let written = false;
    try {
      const update = {
        isSent,
        deliveryStatus,
        platformMessageId,
        ...(isSent && { sentAt: nowISO() }),
        metadata: JSON.stringify({
          ...parseMetadata(row),
          ...outcome.metadata,
          ...(errorMessage && { error: errorMessage })
        })
      };
      await retryWrite(async () => this.db.update(messages).set(update).where(
        isSent ? eq(messages.id, messageId) : and(eq(messages.id, messageId), eq(messages.isSent, false))
      ));
      written = true;
    } catch (error) {
      log.error('Failed to persist delivery status', { messageId, deliveryStatus }, error instanceof Error ? error : String(error));
    }

    try {
      // First human reply: stamped only once the platform accepted the message
      // (covers the immediate path and the recall-window alarm path). The
      // message's own createdAt is used so the metric measures when the agent
      // answered, not the recall-window hold.
      if (isSent) {
        await stampFirstResponse(this.db, row.conversationId, row.createdAt ?? nowISO());
        // The reply triggers cleared 待回覆 only now; the list has no message event for this.
        await broadcastWaitMarker(this.bindings, row.conversationId);
      }
    } catch (error) {
      log.warn('Post-delivery update failed (non-fatal)', {
        messageId,
        error: error instanceof Error ? error.message : String(error)
      });
    }

    try {
      const data = {
        deliveryStatus,
        isSent,
        platformMessageId,
        timestamp: nowISO(),
        ...(errorMessage && { error: errorMessage })
      };
      const broadcastService = new WebSocketBroadcastService(this.bindings);
      await broadcastService.broadcastMessageEvent({
        type: 'message_updated',
        conversationId: row.conversationId,
        messageId,
        agentId: row.agentSenderId || '',
        data,
        priority: 'normal'
      });
      await this.notifyCustomerConversationMessageUpdated(row.conversationId, messageId, data);
      log.info('Broadcasted message update', { deliveryStatus });
    } catch (error) {
      log.warn('Failed to broadcast delivery status (non-fatal)', {
        messageId,
        error: error instanceof Error ? error.message : String(error)
      });
    }
    return written;
  }

  private async notifyCustomerConversationMessageUpdated(
    conversationId: string,
    messageId: string,
    data: CustomerConversationMessageUpdate
  ): Promise<void> {
    try {
      if (!this.bindings.CUSTOMER_CONVERSATION_DO) {
        return;
      }

      const doId = this.bindings.CUSTOMER_CONVERSATION_DO.idFromName(conversationId);
      const doStub = this.bindings.CUSTOMER_CONVERSATION_DO.get(doId);
      const response = await doStub.fetch(new Request('https://customer-conversation-do/notify-message-updated', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId,
          messageId,
          data
        })
      }));

      if (!response.ok) {
        log.warn('CustomerConversationDO message_updated notify returned non-ok', {
          messageId,
          status: response.status
        });
      }
    } catch (error) {
      log.warn('CustomerConversationDO message_updated notify failed', {
        messageId,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
}
