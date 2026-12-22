import { and, eq, getTableColumns, inArray, isNull, or, sql } from 'drizzle-orm';
import { SQLiteAsyncDialect } from 'drizzle-orm/sqlite-core';
import type { Database } from '@/db/drizzle-factory';
import { fileAttachments, messages } from '@/db/schema';

/** A failed agent message of this conversation that has not been resent yet. */
function retryable(messageId: string, conversationId: string) {
  return sql`${messages.id} = ${messageId} and ${messages.conversationId} = ${conversationId}
    and ${messages.senderType} = 'agent' and ${messages.deliveryStatus} = 'failed'
    and ${messages.deletedAt} is null and coalesce(${messages.isRecalled}, 0) = 0
    and case when json_valid(${messages.metadata}) then json_extract(${messages.metadata}, '$.retriedBy') end is null`;
}

/**
 * Claim all uploads with the message in one D1 transaction, including race revalidation.
 * With replacesMessageId the same transaction also claims that failed message, so it can be
 * resent only once (409 otherwise) and stays retryable when nothing was stored.
 * Returns the message_type actually stored so callers can broadcast the same value.
 */
export async function insertMessageWithAttachments(
  d1: D1Database,
  db: Database,
  message: typeof messages.$inferInsert,
  attachmentIds: unknown,
  uploadedBy: string,
  replacesMessageId?: string
): Promise<string | undefined> {
  const noAttachments = attachmentIds === undefined || (Array.isArray(attachmentIds) && !attachmentIds.length);
  if (noAttachments && !replacesMessageId) {
    await db.insert(messages).values(message);
    return message.messageType;
  }
  if (!noAttachments && (!Array.isArray(attachmentIds) || attachmentIds.length > 10 ||
      attachmentIds.some(id => typeof id !== 'string' || !id) ||
      new Set(attachmentIds).size !== attachmentIds.length)) {
    throw Object.assign(new Error('Invalid attachments'), { status: 400 });
  }
  const ids = noAttachments ? [] : attachmentIds as string[];
  const eligible = and(
    inArray(fileAttachments.id, ids),
    eq(fileAttachments.uploadedBy, uploadedBy),
    isNull(fileAttachments.messageId),
    or(isNull(fileAttachments.conversationId), eq(fileAttachments.conversationId, message.conversationId))
  );
  const attachments = ids.length ? await db.select().from(fileAttachments).where(eligible).all() : [];
  if (attachments.length !== ids.length || attachments.some(file =>
    !ids.includes(file.id) || file.uploadedBy !== uploadedBy || file.messageId !== null ||
    (file.conversationId !== null && file.conversationId !== message.conversationId))) {
    throw Object.assign(new Error('Invalid attachments'), { status: 400 });
  }

  // An attachment-only send is stored as 'file'; when every attachment is an image the
  // conversation list preview should read [圖片] rather than [檔案].
  const stored = message.messageType === 'file' && attachments.length > 0 && attachments.every(file => file.mimeType?.startsWith('image/'))
    ? { ...message, messageType: 'image' as const }
    : message;

  const columns = getTableColumns(messages);
  const entries = Object.entries(stored).filter(([, value]) => value !== undefined);
  const insert = sql`insert into ${messages} (${sql.join(entries.map(([key]) =>
    sql.identifier(columns[key as keyof typeof columns].name)), sql`, `)})
    select ${sql.join(entries.map(([, value]) => sql`${typeof value === 'boolean' ? Number(value) : value}`), sql`, `)}
    where (select count(*) from ${fileAttachments} where ${eligible}) = ${ids.length}
    ${replacesMessageId
      ? sql`and exists (select 1 from ${messages} where ${retryable(replacesMessageId, message.conversationId)})`
      : sql``} returning id`;
  const inserted = sql`exists (select 1 from ${messages} where ${messages.id} = ${message.id})`;
  const statements = [insert];
  if (ids.length) {
    statements.push(sql`update ${fileAttachments} set message_id = ${message.id}, conversation_id = ${message.conversationId}
      where ${eligible} and ${inserted} returning id`);
  }
  if (replacesMessageId) {
    // metadata, not a status or deleted_at: no trigger watches it and the row stays 'failed'.
    statements.push(sql`update ${messages} set metadata = json_set(
        case when json_valid(metadata) then metadata else '{}' end, '$.retriedBy', ${message.id})
      where ${retryable(replacesMessageId, message.conversationId)} and ${inserted} returning id`);
  }
  const dialect = new SQLiteAsyncDialect();
  const [created, ...claims] = await d1.batch(statements.map(statement => {
    const query = dialect.sqlToQuery(statement);
    return d1.prepare(query.sql).bind(...query.params);
  }));
  // Count RETURNING rows, not meta.changes: D1's meta.changes also counts rows written by
  // triggers (the messages INSERT triggers from migrations 0070/0071 update conversations).
  if (created?.results.length !== 1 || (ids.length > 0 && claims[0]?.results.length !== ids.length)) {
    if (replacesMessageId &&
        !(await db.select({ id: messages.id }).from(messages)
          .where(retryable(replacesMessageId, message.conversationId)).get())) {
      throw Object.assign(new Error('This message can no longer be retried'), { status: 409 });
    }
    throw Object.assign(new Error('Attachments are no longer available'), { status: 400 });
  }
  return stored.messageType;
}
