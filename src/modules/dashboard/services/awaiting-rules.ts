// The single definition of "this customer message starts a wait" (migration 0072).
//
// A customer message normally starts (or keeps) a wait for a human reply. Two kinds of
// message are sign-offs and do NOT start one when the conversation already has a human
// agent reply before them:
//   - a sticker
//   - a text that, lower-cased with SIGN_OFF_IGNORED_CHARS removed, is exactly one of
//     SIGN_OFF_PHRASES: thanks, "got it" (收到 / 了解 / 知道了 / 明白), or either of those or
//     好 / 好的 / ok followed by thanks (收到謝謝, 好的，謝謝)
// 好 / 好的 / OK alone are deliberately NOT sign-offs: they can mean "yes, go ahead".
// A first contact (no earlier human reply) always counts, sticker or not.
//
// These SQL fragments are used by the migrations that (re)create the awaiting triggers
// (0072, then 0076 with the current rule; generated from them and verified by tests), the
// nightly heal (awaiting-service.ts) and the tests. Changing the rule needs a new migration.

import { sql, type SQL } from 'drizzle-orm'
import { SQLiteAsyncDialect } from 'drizzle-orm/sqlite-core'
import { SIGN_OFF_IGNORED_CHARS, SIGN_OFF_PHRASES } from '@shared/api-contracts';

export { SIGN_OFF_IGNORED_CHARS, SIGN_OFF_PHRASES };

/** SQL for the content of `alias`, normalized like isSignOffMessage (LOWER + every ignored char removed). */
function normalizedContentSql(alias: string): string {
  return SIGN_OFF_IGNORED_CHARS.reduce((expr, ch) => `REPLACE(${expr}, '${ch}', '')`, `LOWER(${alias}.content)`);
}

/** The accepted-human-reply predicate for a message alias (same definition as migration 0070). */
function humanReplyPredicate(alias: SQL): SQL {
  return sql`${alias}.sender_type = 'agent'
    AND ${alias}.deleted_at IS NULL
    AND COALESCE(${alias}.is_recalled, 0) = 0
    AND COALESCE(${alias}.is_sent, 1) = 1
    AND (${alias}.metadata IS NULL OR ${alias}.metadata NOT LIKE '%"broadcastId"%')`;
}

// The raw D1 maintenance queries and the Drizzle list query use the same predicate.
const dialect = new SQLiteAsyncDialect()
const priorHumanReply = dialect.sqlToQuery(humanReplyPredicate(sql`hr`)).sql
const latestHumanReply = dialect.sqlToQuery(humanReplyPredicate(sql`am`)).sql

/** True when the customer message `alias` is, by itself, a sign-off (sticker or thanks text). */
export function signOffSql(alias: string): string {
  const list = SIGN_OFF_PHRASES.map(p => `'${p}'`).join(', ');
  return `(${alias}.message_type = 'sticker'
    OR (${alias}.message_type = 'text'
        AND ${normalizedContentSql(alias)} IN (${list})))`;
}

/**
 * True when the customer message `alias` counts toward a wait: everything except a sign-off
 * that comes after an accepted human reply in the same conversation.
 */
export function startsWaitSql(alias: string): string {
  return `NOT (${signOffSql(alias)}
    AND EXISTS (
      SELECT 1 FROM messages hr
      WHERE hr.conversation_id = ${alias}.conversation_id
        AND ${priorHumanReply}
        AND hr.created_at < ${alias}.created_at
    ))`;
}

/** "No human agent ever replied" for the conversation row aliased `convAlias` (an id column reference). */
export function neverRepliedPredicate(convIdRef: SQL): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM messages nr
    WHERE nr.conversation_id = ${convIdRef}
      AND ${humanReplyPredicate(sql`nr`)}
  )`;
}

export const neverRepliedForC = dialect.sqlToQuery(neverRepliedPredicate(sql`c.id`)).sql

/**
 * The wait marker for a conversation: the EARLIEST non-deleted customer message after the last accepted
 * human reply that is not a sign-off (see startsWaitSql), and after the conversation was last closed
 * (unread_floor_at, migration 0077: closing settles everything before it, so a reopened conversation
 * waits from the reopening message, not from months-old ones). NULL when nothing is unanswered.
 * `convIdRef` is the SQL reference to the conversation id (a column or NEW.conversation_id).
 */
export function awaitingExpression(convIdRef: string, useConversationIndex = false): string {
  return `(
  SELECT MIN(cm.created_at)
  FROM messages cm${useConversationIndex ? ' INDEXED BY idx_messages_conv_sender_deleted_created' : ''}
  WHERE cm.conversation_id = ${convIdRef}
    AND cm.sender_type = 'customer'
    AND cm.deleted_at IS NULL
    AND cm.created_at > COALESCE((
      SELECT MAX(am.created_at)
      FROM messages am
      WHERE am.conversation_id = ${convIdRef}
        AND ${latestHumanReply}
    ), '')
    AND cm.created_at > COALESCE((
      SELECT fc.unread_floor_at FROM conversations fc WHERE fc.id = ${convIdRef}
    ), '')
    AND ${startsWaitSql('cm')}
)`;
}
