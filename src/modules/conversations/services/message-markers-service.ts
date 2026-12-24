// conversations.last_customer_message_at / last_agent_message_at self-heal (migration 0071)
//
// Triggers on messages keep both markers exact (insert = max, soft delete / undelete =
// re-derive). This is the safety net for a dropped trigger or a direct SQL edit: the nightly
// cron re-derives the markers for conversations with a message in the last
// MARKER_HEAL_WINDOW_DAYS days and rewrites only the rows that disagree (IS NOT), so an
// already-correct database costs reads only.

import type { RowsReadMeter } from '@/utils/d1-rows-read';
import { DAY_MS, isoOf } from '@/utils/taipei-time';

export const MARKER_HEAL_WINDOW_DAYS = 2;

/**
 * Metadata key on broadcast rows that do not count as an answer for unread (migration 0080). Broadcasts
 * sent before it carry only "broadcastId" and keep counting, so old questions stay read.
 */
export const BROADCAST_KEEPS_UNREAD_KEY = 'broadcastKeepsUnread';

/**
 * True when the agent / system message `alias` ends the unread state of earlier customer messages.
 * An agent reply only once the platform accepted it and while it is not recalled (migration 0081).
 */
export function endsUnreadSql(alias: string): string {
  return `(${alias}.metadata IS NULL OR ${alias}.metadata NOT LIKE '%"${BROADCAST_KEEPS_UNREAD_KEY}"%')
      AND (${alias}.sender_type = 'system' OR (COALESCE(${alias}.is_sent, 1) = 1 AND COALESCE(${alias}.is_recalled, 0) = 0))`;
}

/**
 * The definition of conversations.last_agent_message_at, used by the heal; the triggers of migration 0081
 * carry the same SQL. Live unread queries read the column instead of repeating it.
 */
export function lastAgentMessageExpression(convIdRef: string): string {
  return `(SELECT MAX(m.created_at) FROM messages m
    WHERE m.conversation_id = ${convIdRef} AND m.sender_type IN ('agent', 'system') AND m.deleted_at IS NULL
      AND ${endsUnreadSql('m')})`;
}

export async function healMessageMarkers(
  db: D1Database,
  nowMs: number,
  meter?: RowsReadMeter
): Promise<{ corrected: number }> {
  const since = isoOf(nowMs - MARKER_HEAL_WINDOW_DAYS * DAY_MS);
  const customer = `(SELECT MAX(m.created_at) FROM messages m
    WHERE m.conversation_id = conversations.id AND m.sender_type = 'customer' AND m.deleted_at IS NULL)`;
  const agent = lastAgentMessageExpression('conversations.id');
  const result = await db.prepare(`
    UPDATE conversations
    SET last_customer_message_at = ${customer}, last_agent_message_at = ${agent}
    WHERE id IN (SELECT conversation_id FROM messages WHERE created_at >= ?)
      AND (last_customer_message_at IS NOT ${customer} OR last_agent_message_at IS NOT ${agent})
  `).bind(since).run();
  meter?.track(result);
  return { corrected: Number(result.meta?.changes ?? 0) };
}
