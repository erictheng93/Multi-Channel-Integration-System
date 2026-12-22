import type { Bindings } from '@/types';
import type { WebSocketBroadcastService } from '@/services/websocket-broadcast-service';
import { createContextLogger } from '@/utils/logger';

const log = createContextLogger('MediaUpdateNotifier');

/**
 * Tell clients that a message's attachments are now stored. Never throws: the media is already
 * persisted, so a failure here must not make a queue job store it again.
 */
export async function announceMediaStored(
  env: Bindings,
  broadcastService: WebSocketBroadcastService,
  conversationId: string,
  messageId: string,
  attachments: unknown[]
): Promise<void> {
  // Global WebSocket (conversation list)
  try {
    await broadcastService.broadcastMessageEvent({
      type: 'message_updated',
      conversationId,
      messageId,
      data: { file_attachments: attachments },
      priority: 'high'
    });
  } catch (broadcastErr) {
    log.warn('Media message_updated broadcast failed (non-critical)', {
      messageId,
      error: broadcastErr instanceof Error ? broadcastErr.message : String(broadcastErr)
    });
  }

  // Open conversation views only hear CustomerConversationDO
  try {
    if (env.CUSTOMER_CONVERSATION_DO) {
      const doId = env.CUSTOMER_CONVERSATION_DO.idFromName(conversationId);
      await env.CUSTOMER_CONVERSATION_DO.get(doId).fetch(new Request('https://customer-conversation-do/notify-message-updated', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, messageId, data: { file_attachments: attachments } })
      }));
    }
  } catch (doErr) {
    log.warn('CustomerConversationDO message_updated notify failed', {
      error: doErr instanceof Error ? doErr.message : String(doErr)
    });
  }
}
