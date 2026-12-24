import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Bindings, DbUser, LineReplyMessage } from '@/types';
import type { Database } from '@/db/drizzle-factory';
import {
  broadcastAttachments,
  broadcastRecipients,
  broadcasts,
  channelIntegrations,
  conversations,
  fileAttachments,
  messages,
} from '@/db/schema';
import { nowISO } from '@/utils/timestamp';
import {
  BROADCAST_DAILY_RECIPIENT_LIMIT_PER_AGENT,
} from '@/constants/limits';
import {
  getLineMessageQuota,
  getLineMessageUsage,
  multicastLineMessage,
} from '@/utils/line';
import { getSignedFileUrl, PERSISTENT_ATTACHMENT_URL_TTL_SECONDS } from '@/utils/file-url';
import { createContextLogger } from '@/utils/logger';
import { BROADCAST_KEEPS_UNREAD_KEY } from '@modules/conversations/services/message-markers-service';
import { resolveQuotaReserveRatio, hashToken } from '@modules/broadcast/services/line-quota-monitor-service';
import { ChannelCredentialService } from '@modules/integrations/services/channel-credential-service';
import {
  BroadcastServiceError,
  type BroadcastRecipientErrorReason,
  type BroadcastSendStats,
} from '@modules/broadcast/types';
import {
  BROADCAST_ATTACHMENT_INSERT_CHUNK_SIZE,
  BROADCAST_IN_ARRAY_CHUNK_SIZE,
  BROADCAST_WRITE_UNITS_PER_BATCH,
  chunkItems,
  runInBatches,
} from './d1-chunks';
import {
  assertObjectsExist,
  ImageObjectMissingError,
  buildBroadcastLineMessages,
  groupWriteBackUnits,
  type BroadcastImageFile,
} from './broadcast-content';

const log = createContextLogger('BroadcastSender');
const PHASE1_LINE_RECIPIENT_LIMIT = 5000;
/** One multicast request per call, so each batch is recorded before the next one is sent. */
const LINE_MULTICAST_BATCH_SIZE = 500;
/** A 'sending' broadcast with no progress for this long has lost its request; a live batch takes seconds. */
const STALE_SENDING_MS = 30 * 60 * 1000;
const STALE_BROADCASTS_PER_RUN = 20;

const staleSendingCutoff = (now: number) => new Date(now - STALE_SENDING_MS).toISOString();

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** ISO instant of 00:00 Asia/Taipei (UTC+8, no DST) for the day containing `now`. */
function taipeiDayStartISO(now: number): string {
  const shifted = now + TAIPEI_OFFSET_MS;
  return new Date(shifted - (shifted % (24 * 60 * 60 * 1000)) - TAIPEI_OFFSET_MS).toISOString();
}

function parseEnvNumber(raw: string | undefined, fallback: number, valid: (n: number) => boolean): number {
  const parsed = raw === undefined || raw.trim() === '' ? Number.NaN : Number(raw);
  return valid(parsed) ? parsed : fallback;
}

type PendingRecipient = typeof broadcastRecipients.$inferSelect;

type TokenGroup<T extends { resolvedTeamId: number | null } = PendingRecipient> = {
  token: string;
  recipients: T[];
};

export interface BroadcastDeliveryPreview {
  /** Sendable LINE recipients per LINE channel; channelKey matches the line-quota snapshot items. */
  tokenGroups: Array<{ channelKey: string; recipientCount: number }>;
  /** LINE recipients whose team has no LINE credentials (and no system default exists). */
  noCredentialsCount: number;
  /** Per-agent daily recipient cap; null for admins (exempt). */
  dailyCap: { limit: number; used: number; remaining: number } | null;
}

export class BroadcastSenderService {
  private readonly credentialService: ChannelCredentialService;

  constructor(
    private readonly db: Database,
    private readonly env: Bindings
  ) {
    this.credentialService = new ChannelCredentialService(env);
  }

  async send(broadcastId: string, actor: DbUser): Promise<BroadcastSendStats> {
    const broadcast = await this.db.query.broadcasts.findFirst({
      where: and(eq(broadcasts.id, broadcastId), isNull(broadcasts.deletedAt)),
    });

    if (!broadcast) {
      throw new BroadcastServiceError('BROADCAST_NOT_FOUND', 'Broadcast not found', 404);
    }

    const allowance = this.dailyAllowance(broadcastId, actor);
    await this.assertDailyRecipientAllowance(allowance);

    // The cap is re-checked inside the transition itself: D1 runs one statement at a time, so a
    // concurrent send of another draft that already moved to 'sending' is counted here and two
    // requests can never both pass the pre-check above and overshoot the cap together.
    const transitioned = await this.db
      .update(broadcasts)
      .set({ status: 'sending', updatedAt: nowISO() })
      .where(and(
        eq(broadcasts.id, broadcastId),
        eq(broadcasts.status, 'draft'),
        allowance ? sql`(${allowance.used}) + (${allowance.wanted}) <= ${allowance.limit}` : undefined
      ))
      .returning({ id: broadcasts.id });

    if (transitioned.length === 0) {
      // Lost the cap to a concurrent send: report it as the cap, not as a status conflict.
      await this.assertDailyRecipientAllowance(allowance);
      throw new BroadcastServiceError(
        'INVALID_BROADCAST_STATUS',
        'Broadcast is not in draft status',
        409
      );
    }

    try {
      const images = await this.loadImages(broadcastId);
      const lineMessages = buildBroadcastLineMessages(broadcast.content, images);

      const pendingRecipients = await this.db
        .select()
        .from(broadcastRecipients)
        .where(
          and(
            eq(broadcastRecipients.broadcastId, broadcastId),
            eq(broadcastRecipients.status, 'pending')
          )
        );

      const lineRecipients = pendingRecipients.filter((recipient) => recipient.platform === 'line');
      const unsupportedRecipients = pendingRecipients.filter((recipient) => recipient.platform !== 'line');

      if (lineRecipients.length > PHASE1_LINE_RECIPIENT_LIMIT) {
        await this.restoreDraftStatus(broadcastId);
        throw new BroadcastServiceError(
          'LINE_RECIPIENT_LIMIT_EXCEEDED',
          'Phase 1 supports at most 5000 LINE recipients',
          422
        );
      }

      const tokenGroups = await this.resolveTokenGroups(lineRecipients);

      // All-or-nothing quota check BEFORE any recipient is marked: if any channel would dip into the
      // support-reply reserve (or its quota cannot be read), nothing is sent and the broadcast goes back
      // to draft with every recipient still pending, so the agent can resend it later unchanged.
      let quotaBlockedCount = 0;
      const inFlight = await this.pendingOnOtherSends(broadcastId);
      for (const group of tokenGroups.sendable) {
        if (!(await this.hasQuota(group.token, group.recipients.length + (inFlight.get(group.token) ?? 0)))) {
          quotaBlockedCount += group.recipients.length;
        }
      }
      if (quotaBlockedCount > 0) {
        await this.restoreDraftStatus(broadcastId);
        throw new BroadcastServiceError(
          'QUOTA_INSUFFICIENT',
          `LINE quota is insufficient for ${quotaBlockedCount} recipient(s)`,
          409
        );
      }

      await this.markRecipients(unsupportedRecipients, 'skipped', 'platform_not_supported_phase1');
      await this.markRecipients(tokenGroups.skippedNoCredentials, 'skipped', 'no_channel_credentials');

      const sentRecipients: PendingRecipient[] = [];
      for (const group of tokenGroups.sendable) {
        const groupSent = await this.sendLineGroup(broadcastId, group, lineMessages);
        sentRecipients.push(...groupSent);
      }

      try {
        await this.writeBackConversationMessages(broadcastId, broadcast.content, images, actor, sentRecipients);
      } catch (error) {
        log.error(
          'Broadcast write-back failed',
          { broadcastId, sentCount: sentRecipients.length },
          error instanceof Error ? error : String(error)
        );
      }

      return this.finalizeBroadcast(broadcastId);
    } catch (error) {
      if (error instanceof BroadcastServiceError) {
        throw error;
      }

      log.error('Broadcast send failed unexpectedly', { broadcastId }, error instanceof Error ? error : String(error));
      await this.failRemainingPendingRecipients(broadcastId);
      return this.finalizeBroadcast(broadcastId);
    }
  }

  /**
   * Per-agent daily cap queries; null for admins (exempt).
   * Today's usage = non-skipped recipients of this agent's broadcasts finalized today (sentAt)
   * or still sending today (updatedAt), excluding the broadcast being sent.
   * Used both as a pre-check (for the error message) and inside the draft -> sending UPDATE (atomic).
   */
  private dailyAllowance(broadcastId: string, actor: DbUser) {
    if (actor.role === 'admin') {
      return null;
    }

    const limit = parseEnvNumber(
      this.env.BROADCAST_DAILY_RECIPIENT_LIMIT_PER_AGENT,
      BROADCAST_DAILY_RECIPIENT_LIMIT_PER_AGENT,
      (n) => Number.isInteger(n) && n >= 0
    );
    const dayStart = taipeiDayStartISO(Date.now());

    const used = this.db
      .select({ count: sql<number>`count(*)` })
      .from(broadcastRecipients)
      .innerJoin(broadcasts, eq(broadcasts.id, broadcastRecipients.broadcastId))
      .where(
        and(
          eq(broadcasts.createdBy, String(actor.id)),
          ne(broadcasts.id, broadcastId),
          isNull(broadcasts.deletedAt),
          ne(broadcastRecipients.status, 'skipped'),
          or(
            gte(broadcasts.sentAt, dayStart),
            and(eq(broadcasts.status, 'sending'), gte(broadcasts.updatedAt, dayStart))
          )
        )
      );
    const wanted = this.db
      .select({ count: sql<number>`count(*)` })
      .from(broadcastRecipients)
      .where(
        and(
          eq(broadcastRecipients.broadcastId, broadcastId),
          eq(broadcastRecipients.status, 'pending'),
          eq(broadcastRecipients.platform, 'line')
        )
      );
    return { limit, used, wanted };
  }

  /** Throws DAILY_RECIPIENT_LIMIT_EXCEEDED when the cap is already reached; sends nothing. */
  private async assertDailyRecipientAllowance(
    allowance: ReturnType<BroadcastSenderService['dailyAllowance']>
  ): Promise<void> {
    if (!allowance) {
      return;
    }

    const [[usedRow], [pendingRow]] = await Promise.all([allowance.used, allowance.wanted]);
    const used = Number(usedRow?.count ?? 0);
    const wanted = Number(pendingRow?.count ?? 0);
    if (used + wanted > allowance.limit) {
      const remaining = Math.max(0, allowance.limit - used);
      throw new BroadcastServiceError(
        'DAILY_RECIPIENT_LIMIT_EXCEEDED',
        `今日群發人數已達上限（剩餘 ${remaining} 人），本次需要 ${wanted} 人`,
        429
      );
    }
  }

  private async loadImages(broadcastId: string): Promise<Array<BroadcastImageFile & { previewUrl: string }>> {
    const links = await this.db
      .select({
        attachmentId: broadcastAttachments.attachmentId,
        previewAttachmentId: broadcastAttachments.previewAttachmentId,
      })
      .from(broadcastAttachments)
      .where(eq(broadcastAttachments.broadcastId, broadcastId))
      .orderBy(asc(broadcastAttachments.position));
    if (links.length === 0) {
      return [];
    }

    const files = await this.db
      .select()
      .from(fileAttachments)
      .where(inArray(fileAttachments.id, links.flatMap((l) => [l.attachmentId, l.previewAttachmentId])));
    const byId = new Map(files.map((file) => [file.id, file]));
    const keys = links.flatMap((link) => {
      const original = byId.get(link.attachmentId);
      const preview = byId.get(link.previewAttachmentId);
      return [original?.r2Key, preview?.r2Key].filter((key): key is string => Boolean(key));
    });
    try {
      await assertObjectsExist(keys, (key) => this.env.R2_BUCKET.head(key));
    } catch (error) {
      if (!(error instanceof ImageObjectMissingError)) {
        // R2 failed to answer; nothing was sent, so give the draft back and let the caller retry.
        log.error('Broadcast image check failed; restoring draft', { broadcastId }, error instanceof Error ? error : String(error));
        await this.restoreDraftStatus(broadcastId);
        throw new BroadcastServiceError('STORAGE_UNAVAILABLE', 'Image storage is unavailable, try again', 503);
      }
      throw new Error(`Broadcast ${broadcastId} image object missing in storage: ${error.key}`);
    }
    const sign = (r2Key: string) => getSignedFileUrl(this.env, r2Key, PERSISTENT_ATTACHMENT_URL_TTL_SECONDS);

    return Promise.all(links.map(async (link) => {
      const original = byId.get(link.attachmentId);
      const preview = byId.get(link.previewAttachmentId);
      if (!original || !preview) {
        throw new Error(`Broadcast ${broadcastId} references a missing attachment`);
      }
      return {
        filename: original.filename,
        mimeType: original.mimeType,
        fileSize: original.fileSize,
        r2Key: original.r2Key,
        url: await sign(original.r2Key),
        previewUrl: await sign(preview.r2Key),
      };
    }));
  }

  /** Read-only view of how `send` would split these LINE recipients, plus the actor's daily cap usage. */
  async previewDelivery(
    lineRecipients: Array<{ resolvedTeamId: number | null }>,
    actor: DbUser
  ): Promise<BroadcastDeliveryPreview> {
    const groups = await this.resolveTokenGroups(lineRecipients);
    const tokenGroups = await Promise.all(
      groups.sendable.map(async (group) => ({
        channelKey: await hashToken(group.token),
        recipientCount: group.recipients.length,
      }))
    );

    const allowance = this.dailyAllowance('', actor);
    let dailyCap: BroadcastDeliveryPreview['dailyCap'] = null;
    if (allowance) {
      const [usedRow] = await allowance.used;
      const used = Number(usedRow?.count ?? 0);
      dailyCap = { limit: allowance.limit, used, remaining: Math.max(0, allowance.limit - used) };
    }

    return { tokenGroups, noCredentialsCount: groups.skippedNoCredentials.length, dailyCap };
  }

  private async resolveTokenGroups<T extends { resolvedTeamId: number | null }>(recipients: T[]): Promise<{
    sendable: Array<TokenGroup<T>>;
    skippedNoCredentials: T[];
  }> {
    const byTeam = new Map<number | null, T[]>();
    for (const recipient of recipients) {
      const key = recipient.resolvedTeamId ?? null;
      byTeam.set(key, [...(byTeam.get(key) ?? []), recipient]);
    }

    const byToken = new Map<string, T[]>();
    const skippedNoCredentials: T[] = [];

    for (const [teamId, teamRecipients] of byTeam.entries()) {
      const token = teamId ? await this.getTeamLineAccessToken(teamId) : null;
      const resolvedToken = token ?? this.env.LINE_CHANNEL_ACCESS_TOKEN;

      if (!resolvedToken) {
        skippedNoCredentials.push(...teamRecipients);
        continue;
      }

      byToken.set(resolvedToken, [...(byToken.get(resolvedToken) ?? []), ...teamRecipients]);
    }

    return {
      sendable: [...byToken.entries()].map(([token, groupRecipients]) => ({
        token,
        recipients: groupRecipients,
      })),
      skippedNoCredentials,
    };
  }

  private async getTeamLineAccessToken(teamId: number): Promise<string | null> {
    const integration = await this.db.query.channelIntegrations.findFirst({
      where: and(
        eq(channelIntegrations.teamId, teamId),
        eq(channelIntegrations.platform, 'line'),
        eq(channelIntegrations.isActive, true)
      ),
      orderBy: desc(channelIntegrations.createdAt),
    });

    if (!integration) {
      return null;
    }

    const credentials = await this.credentialService.getDecryptedCredentials(integration);
    return credentials.accessToken ?? null;
  }

  /** Recipients other live sends have yet to deliver, per channel token: LINE usage does not include them yet. */
  private async pendingOnOtherSends(broadcastId: string): Promise<Map<string, number>> {
    const rows = await this.db
      .select({ resolvedTeamId: broadcastRecipients.resolvedTeamId })
      .from(broadcastRecipients)
      .innerJoin(broadcasts, eq(broadcasts.id, broadcastRecipients.broadcastId))
      .where(and(
        eq(broadcasts.status, 'sending'),
        ne(broadcasts.id, broadcastId),
        // A stale row must not hold quota forever
        gte(broadcasts.updatedAt, staleSendingCutoff(Date.now())),
        eq(broadcastRecipients.status, 'pending'),
        eq(broadcastRecipients.platform, 'line')
      ));
    const { sendable } = await this.resolveTokenGroups(rows);
    return new Map(sendable.map((group) => [group.token, group.recipients.length]));
  }

  /** LINE counts one message per recipient per request, whatever the number of message objects. */
  private async hasQuota(token: string, recipientCount: number): Promise<boolean> {
    const [quota, usage] = await Promise.all([
      getLineMessageQuota(token),
      getLineMessageUsage(token),
    ]);

    if (!quota.success || !usage.success) {
      log.warn('LINE quota precheck failed; blocking group conservatively', {
        quotaError: quota.error,
        usageError: usage.error,
      });
      return false;
    }

    if (quota.type !== 'limited') {
      return true;
    }

    const total = quota.value ?? 0;
    const reserve = Math.ceil(total * resolveQuotaReserveRatio(this.env));
    const remaining = total - (usage.totalUsage ?? 0);
    return remaining - recipientCount >= reserve;
  }

  private async sendLineGroup(
    broadcastId: string,
    group: TokenGroup,
    lineMessages: LineReplyMessage[]
  ): Promise<PendingRecipient[]> {
    const delivered: PendingRecipient[] = [];
    for (const batch of chunkItems(group.recipients, LINE_MULTICAST_BATCH_SIZE)) {
      let failedUserIds: Set<string>;
      try {
        const result = await multicastLineMessage(
          group.token,
          batch.map((recipient) => recipient.platformUserId),
          lineMessages
        );
        failedUserIds = new Set(result.failedUserIds ?? []);
      } catch (error) {
        log.error('LINE multicast threw during broadcast send', {}, error instanceof Error ? error : String(error));
        failedUserIds = new Set(batch.map((recipient) => recipient.platformUserId));
      }

      const failed = batch.filter((recipient) => failedUserIds.has(recipient.platformUserId));
      const sent = batch.filter((recipient) => !failedUserIds.has(recipient.platformUserId));
      await this.recordOutcome(broadcastId, failed, sent);
      delivered.push(...sent);
    }
    return delivered;
  }

  /**
   * A D1 error here says nothing about delivery, so it never turns into a failed status. One retry;
   * after that the rows stay 'pending' (outcome unrecorded). Also moves updatedAt, the stale-send clock.
   */
  private async recordOutcome(broadcastId: string, failed: PendingRecipient[], sent: PendingRecipient[]): Promise<void> {
    const write = async () => {
      await this.markRecipients(failed, 'failed', 'line_api_failed');
      await this.markRecipients(sent, 'sent');
      await this.db.update(broadcasts).set({ updatedAt: nowISO() }).where(eq(broadcasts.id, broadcastId));
    };
    try {
      await write().catch(write);
    } catch (error) {
      log.error(
        'Broadcast delivery bookkeeping failed',
        { broadcastId, sentCount: sent.length, failedCount: failed.length },
        error instanceof Error ? error : String(error)
      );
    }
  }

  private async writeBackConversationMessages(
    broadcastId: string,
    content: string,
    images: BroadcastImageFile[],
    actor: DbUser,
    sentRecipients: PendingRecipient[]
  ): Promise<void> {
    if (sentRecipients.length === 0) {
      return;
    }

    const customerIds = sentRecipients
      .map((recipient) => recipient.customerId)
      .filter((customerId): customerId is number => customerId !== null);
    if (customerIds.length === 0) {
      return;
    }

    const conversationRows: Array<{
      id: string;
      customerId: number;
      createdAt: string | null;
    }> = [];
    for (const customerIdChunk of chunkItems(customerIds, BROADCAST_IN_ARRAY_CHUNK_SIZE)) {
      const rows = await this.db
        .select({
          id: conversations.id,
          customerId: conversations.customerId,
          createdAt: conversations.createdAt,
        })
        .from(conversations)
        .where(and(inArray(conversations.customerId, customerIdChunk), isNull(conversations.deletedAt)))
        .orderBy(desc(conversations.createdAt));
      conversationRows.push(...rows);
    }

    const latestByCustomer = new Map<number, string>();
    for (const conversation of conversationRows) {
      if (!latestByCustomer.has(conversation.customerId)) {
        latestByCustomer.set(conversation.customerId, conversation.id);
      }
    }

    const timestamp = nowISO();
    const messageRows = sentRecipients.flatMap((recipient) => {
      if (recipient.customerId === null) {
        return [];
      }
      const conversationId = latestByCustomer.get(recipient.customerId);
      if (!conversationId) {
        return [];
      }

      return [{
        id: crypto.randomUUID(),
        conversationId,
        senderType: 'agent',
        agentSenderId: String(actor.id),
        content,
        messageType: images.length > 0 ? 'image' : 'text',
        isSent: true,
        sentAt: timestamp,
        deliveryStatus: 'delivered',
        senderName: actor.displayName,
        // Both keys are matched as text by SQL: broadcastId means "not a reply" (待回覆), the second keeps
        // the customer's unread messages unread (migration 0080).
        metadata: JSON.stringify({ broadcastId, [BROADCAST_KEEPS_UNREAD_KEY]: true }),
        createdAt: timestamp,
      } satisfies typeof messages.$inferInsert];
    });

    const units = groupWriteBackUnits(messageRows, images, String(actor.id), timestamp).map((unit) => [
      this.db.insert(messages).values(unit.messages),
      ...chunkItems(unit.attachments, BROADCAST_ATTACHMENT_INSERT_CHUNK_SIZE)
        .map((chunk) => this.db.insert(fileAttachments).values(chunk)),
    ] as const);
    // Whole units per batch: a message and its images commit in the same transaction.
    await runInBatches(units, BROADCAST_WRITE_UNITS_PER_BATCH, (batch) => {
      const [first, ...rest] = batch.flat();
      return this.db.batch([first, ...rest]);
    });
  }

  private async markRecipients(
    recipients: PendingRecipient[],
    status: 'sent' | 'failed' | 'skipped',
    errorReason?: BroadcastRecipientErrorReason
  ): Promise<void> {
    if (recipients.length === 0) {
      return;
    }

    const now = nowISO();
    for (const recipientChunk of chunkItems(recipients, BROADCAST_IN_ARRAY_CHUNK_SIZE)) {
      await this.db
        .update(broadcastRecipients)
        .set({
          status,
          errorReason: errorReason ?? null,
          sentAt: status === 'sent' ? now : null,
        })
        .where(inArray(broadcastRecipients.id, recipientChunk.map((recipient) => recipient.id)));
    }
  }

  private async failRemainingPendingRecipients(broadcastId: string): Promise<void> {
    await this.db
      .update(broadcastRecipients)
      .set({ status: 'failed', errorReason: 'line_api_failed' })
      .where(
        and(
          eq(broadcastRecipients.broadcastId, broadcastId),
          eq(broadcastRecipients.status, 'pending')
        )
      );
  }

  private async restoreDraftStatus(broadcastId: string): Promise<void> {
    await this.db
      .update(broadcasts)
      .set({ status: 'draft', updatedAt: nowISO() })
      .where(eq(broadcasts.id, broadcastId));
  }

  /**
   * Cron: close broadcasts whose request died mid-send. Never sends anything. Recipients still
   * 'pending' stay so (outcome unknown), which makes the broadcast partial_failed, never completed.
   */
  async finalizeStaleBroadcasts(now: number = Date.now()): Promise<number> {
    const cutoff = staleSendingCutoff(now);
    const stale = await this.db
      .select({ id: broadcasts.id, updatedAt: broadcasts.updatedAt })
      .from(broadcasts)
      .where(and(eq(broadcasts.status, 'sending'), lt(broadcasts.updatedAt, cutoff)))
      .limit(STALE_BROADCASTS_PER_RUN);

    for (const row of stale) {
      const stats = await this.finalizeBroadcast(row.id, { cutoff, sentAt: row.updatedAt ?? cutoff });
      log.warn('Finalized a stale sending broadcast', { ...stats });
    }
    return stale.length;
  }

  /** `stale` makes the write a claim: it applies only while the row is still an abandoned send. */
  private async finalizeBroadcast(
    broadcastId: string,
    stale?: { cutoff: string; sentAt: string }
  ): Promise<BroadcastSendStats> {
    const recipients = await this.db
      .select({ status: broadcastRecipients.status })
      .from(broadcastRecipients)
      .where(eq(broadcastRecipients.broadcastId, broadcastId));

    const sentCount = recipients.filter((recipient) => recipient.status === 'sent').length;
    const failedCount = recipients.filter((recipient) => recipient.status === 'failed').length;
    const skippedCount = recipients.filter((recipient) => recipient.status === 'skipped').length;
    // Unrecorded outcomes: 'failed' would read as "nobody got it" and invite a duplicate resend
    const unknownCount = recipients.filter((recipient) => recipient.status === 'pending').length;
    const status = unknownCount > 0
      ? 'partial_failed'
      : failedCount === 0 && sentCount > 0
        ? 'completed'
        : sentCount > 0
          ? 'partial_failed'
          : 'failed';

    const stats: BroadcastSendStats = {
      broadcastId,
      totalRecipients: recipients.length,
      sentCount,
      failedCount,
      skippedCount,
      status,
    };

    await this.db
      .update(broadcasts)
      .set({
        totalRecipients: stats.totalRecipients,
        sentCount,
        failedCount,
        skippedCount,
        status,
        sentAt: stale?.sentAt ?? nowISO(),
        updatedAt: nowISO(),
      })
      .where(and(
        eq(broadcasts.id, broadcastId),
        stale ? and(eq(broadcasts.status, 'sending'), lt(broadcasts.updatedAt, stale.cutoff)) : undefined
      ));

    return stats;
  }
}
