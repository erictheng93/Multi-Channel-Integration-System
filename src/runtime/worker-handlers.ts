import { handleLineMessageQueue } from '@modules/queue/handlers/line-message-queue';
import { handleLineDeadLetters, LINE_DLQ_NAME, notifyDeadLetters } from '@modules/queue/handlers/line-message-dlq';
import { handleScheduledEvent } from '@modules/system/handlers/task-reminder-main';
import { ReportSchedulerService } from '@modules/reports/services/report-scheduler-service';
import {
  LINE_QUOTA_CRON,
  LineQuotaMonitorService,
} from '@modules/broadcast/services/line-quota-monitor-service';
import { BroadcastSenderService } from '@modules/broadcast/services/broadcast-sender-service';
import { recordWsMetricsSnapshot } from '@modules/websocket/services/realtime-metrics-service';
import { createDbClient } from '@/db/drizzle-factory';
import { aggregateMessageRollup, healRecentMessageRollup } from '@modules/dashboard/services/message-rollup-service';
import { healMessageMarkers } from '@modules/conversations/services/message-markers-service';
import { healAwaitingSince } from '@modules/dashboard/services/awaiting-service';
import { autoCloseIdleConversations } from '@modules/conversations/services/auto-close-service';
import { checkSchemaTriggers } from '@/health-checkers/schema-integrity';
import { RowsReadMeter } from '@/utils/d1-rows-read';
import { refreshAllShopeeTokens } from '@modules/integrations/services/shopee/shopee-token-service';
import { MemberService } from '@modules/teams/services/member-service';
import { NotificationRepository } from '@modules/notifications/repositories/notification-repository';
import type { Bindings } from '../types';
import type { LineQueuePayload } from '../types/bindings';
import { createContextLogger } from '../utils/logger';

const log = createContextLogger('WorkerRuntime');

/** Nightly self-heal and Shopee token keep-alive, UTC 18:00 (Taipei 02:00). Must match an entry in wrangler.toml [triggers].crons. */
export const NIGHTLY_HEAL_CRON = '0 18 * * *';

export async function queue(
  batch: MessageBatch<LineQueuePayload>,
  env: Bindings
): Promise<void> {
  log.info('LINE Queue received batch', { queue: batch.queue, messageCount: batch.messages.length });
  if (batch.queue === LINE_DLQ_NAME) {
    await handleLineDeadLetters(batch, env);
    return;
  }
  await handleLineMessageQueue(batch, env);
}

export async function scheduled(
  event: ScheduledEvent,
  env: Bindings,
  _ctx: ExecutionContext
): Promise<void> {
  log.info('Scheduled event triggered', { cron: event.cron, scheduledTime: event.scheduledTime });

  // The quota and heal crons must not also run the 5-minute reminder/report work (it would run twice).
  if (event.cron === LINE_QUOTA_CRON) {
    // Failed messages the DLQ consumer could not announce itself; never throws
    await notifyDeadLetters(env);
    try {
      const snapshot = await new LineQuotaMonitorService(createDbClient(env.DB), env).refresh('cron');
      log.info('LINE quota snapshot refreshed', { channels: snapshot.items.length });
    } catch (error) {
      log.error('LINE quota poll failed', {}, error instanceof Error ? error : new Error(String(error)));
    }
    return;
  }

  if (event.cron === NIGHTLY_HEAL_CRON) {
    // Nightly (02:00 Taipei) self-heal of the derived dashboard data. No Durable Object
    // alarm: a cron trigger that runs once a night, and each step is bounded.
    await runNightlyHeal(env);
    // Keeps each Shopee shop's 30-day refresh_token alive; per-shop failures are logged inside.
    try {
      const result = await refreshAllShopeeTokens(env);
      if (result.refreshed + result.failed > 0) {log.info('Shopee nightly token refresh', result);}
    } catch (error) {
      log.error('Shopee nightly token refresh crashed', {}, error instanceof Error ? error : new Error(String(error)));
    }
    return;
  }

  const [, , reportStats, rollupResult, staleBroadcasts] = await Promise.allSettled([
    handleScheduledEvent(env),
    // One broadcaster request + one insert + 7-day prune; never throws, no DO alarm involved.
    recordWsMetricsSnapshot(env),
    (async () => {
      const scheduler = new ReportSchedulerService(env);
      return scheduler.processScheduledReports();
    })(),
    // Fold new messages into message_daily_stats. Reads only messages after the watermark.
    aggregateMessageRollup(env.DB, Date.now()),
    // Close broadcasts left 'sending' by a request that died. One bounded query; sends nothing.
    (async () => new BroadcastSenderService(createDbClient(env.DB), env).finalizeStaleBroadcasts())(),
  ]);
  if (staleBroadcasts.status === 'rejected') {
    log.error('Stale broadcast finalization failed', {}, staleBroadcasts.reason instanceof Error ? staleBroadcasts.reason : new Error(String(staleBroadcasts.reason)));
  }
  if (rollupResult.status === 'rejected') {
    log.error('Message rollup aggregation failed', {}, rollupResult.reason instanceof Error ? rollupResult.reason : new Error(String(rollupResult.reason)));
  }
  if (reportStats.status === 'fulfilled' && reportStats.value.processed > 0) {
    log.info('Scheduled reports processed', {
      processed: reportStats.value.processed,
      succeeded: reportStats.value.succeeded,
      failed: reportStats.value.failed
    });
  }
}

/**
 * Recompute derived dashboard data that triggers and the incremental rollup cannot keep exact:
 *  - message_daily_stats for the last 2 Taipei days (recalls, soft deletes, late rows, reassignment)
 *  - conversations.awaiting_since where it disagrees with messages (recalled replies, deleted messages)
 *  - then closes idle, not-waiting conversations (auto-close-service.ts)
 */
async function runNightlyHeal(env: Bindings): Promise<void> {
  const meter = new RowsReadMeter('cron.nightly-heal', 20_000);
  try {
    const rollup = await healRecentMessageRollup(env.DB, Date.now());
    log.info('Message rollup healed', { fromDay: rollup.fromDay, healed: rollup.healed });
  } catch (error) {
    log.error('Message rollup heal failed', {}, error instanceof Error ? error : new Error(String(error)));
  }
  try {
    const awaiting = await healAwaitingSince(env.DB, Date.now(), meter);
    log.info('awaiting_since healed', { corrected: awaiting.corrected });
  } catch (error) {
    log.error('awaiting_since heal failed', {}, error instanceof Error ? error : new Error(String(error)));
  }
  try {
    const markers = await healMessageMarkers(env.DB, Date.now(), meter);
    log.info('Conversation message markers healed', { corrected: markers.corrected });
  } catch (error) {
    log.error('Message marker heal failed', {}, error instanceof Error ? error : new Error(String(error)));
  }
  // Close idle conversations that are not waiting for a reply. After the heals so awaiting_since is exact.
  // One bounded pass (max 200), no alarm; env AUTO_CLOSE_IDLE_DAYS=0 disables it.
  try {
    await autoCloseIdleConversations(env, Date.now(), meter);
  } catch (error) {
    log.error('Idle conversation auto-close failed', {}, error instanceof Error ? error : new Error(String(error)));
  }
  // Delete expired notifications older than 30 days. One bounded DELETE (max 5000 rows) per night,
  // so a backlog drains over a few runs; no alarm.
  try {
    const deleted = await new NotificationRepository(env.DB).deleteExpired();
    log.info('Expired notifications deleted', { deleted });
  } catch (error) {
    log.error('Expired notification cleanup failed', {}, error instanceof Error ? error : new Error(String(error)));
  }
  // Erase members deleted more than 30 days ago. Bounded (max 50) per night; no alarm.
  try {
    const purged = await new MemberService(env.DB, env).purgeDeletedMembers(Date.now());
    if (purged > 0) { log.info('Deleted members purged', { purged }); }
  } catch (error) {
    log.error('Deleted member purge failed', {}, error instanceof Error ? error : new Error(String(error)));
  }
  // A rebuild or restore can silently drop migration-only triggers (it happened on 2026-06-17). The heals above
  // repair the data either way; this makes the lost trigger visible instead of silently degrading.
  try {
    const missing = await checkSchemaTriggers(env.DB, env.CACHE);
    if (missing.length > 0) {
      log.error('Required database triggers are missing; re-run the CREATE TRIGGER statements from migrations 0072 (awaiting) and 0071 (markers)', { missing });
    }
  } catch (error) {
    log.error('Schema trigger check failed', {}, error instanceof Error ? error : new Error(String(error)));
  }
  meter.flush();
}
