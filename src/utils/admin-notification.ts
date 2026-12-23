// In-app notice to every active admin: saved notification (bell, desktop) plus a realtime push.
import { and, eq, isNull } from 'drizzle-orm';
import type { Bindings } from '@/types';
import { createDbClient, type Database } from '@/db/drizzle-factory';
import { agents } from '@/db/schema';
import { createContextLogger } from '@/utils/logger';
import { broadcastNotificationViaWebSocket, createNotificationService } from '@/utils/notification-trigger';
import type { CreateNotificationRequest } from '@modules/notifications';

const log = createContextLogger('AdminNotification');
const NOTIFICATION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface AdminNotice {
  title: string;
  content: string;
  /** `kind` names the notice in logs and tells the frontend where a click leads. */
  data: Record<string, unknown>;
}

/**
 * Returns false when no admin got the notice, so the caller can try again later. True when at least one did:
 * retrying then would duplicate it for the others. Never throws.
 */
export async function notifyAdmins(env: Bindings, notice: AdminNotice, db: Database = createDbClient(env.DB)): Promise<boolean> {
  const kind = notice.data.kind;
  try {
    const rows = await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.role, 'admin'), eq(agents.isActive, true), isNull(agents.deletedAt)));
    const adminIds = rows.map((row) => row.id);
    if (adminIds.length === 0) {
      log.warn('No active admin to notify', { kind });
      return false;
    }

    const expiresAt = new Date(Date.now() + NOTIFICATION_TTL_MS);
    const notifications: CreateNotificationRequest[] = adminIds.map((userId) => ({
      userId,
      type: 'system',
      title: notice.title,
      content: notice.content,
      data: notice.data,
      priority: 'high',
      expiresAt,
    }));
    const result = await createNotificationService(env).createBulk({ notifications });
    if (result.successful.length === 0) {
      log.error('Admin notice was not created', { kind, failed: result.failed.length });
      return false;
    }
    if (result.failed.length > 0 || result.successful.length !== adminIds.length) {
      // No realtime push: `successful` holds only the created ids, so they can no longer be matched to admins.
      log.warn('Admin notice reached only some admins; skipping the realtime push', {
        kind, successful: result.successful.length, failed: result.failed.length,
      });
      return true;
    }
    await pushToOpenTabs(env, adminIds, result.successful, notice);
    log.info('Admin notice sent', { kind, admins: adminIds.length });
    return true;
  } catch (error) {
    log.error('Admin notice failed', { kind }, error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}

/**
 * The frontend stops polling notifications while its WebSocket is up, so a saved notice alone would stay
 * invisible until reload. Awaited because queue() and scheduled() callers have no waitUntil here.
 * Never throws; the notices are already saved, so a failed push changes nothing.
 */
async function pushToOpenTabs(env: Bindings, adminIds: string[], notificationIds: string[], notice: AdminNotice): Promise<void> {
  try {
    const results = await Promise.allSettled(
      adminIds.map((userId, index) =>
        broadcastNotificationViaWebSocket(env, userId, {
          id: notificationIds[index]!,
          type: 'system',
          title: notice.title,
          content: notice.content,
          priority: 'high',
          data: notice.data,
        })
      )
    );
    const failed = results.filter((r) => r.status === 'rejected' || r.value === false).length;
    if (failed > 0) {
      log.warn('Realtime push failed for some admins (notice is saved)', { kind: notice.data.kind, failed });
    }
  } catch (error) {
    log.warn('Realtime push failed (notice is saved)', {
      kind: notice.data.kind, error: error instanceof Error ? error.message : String(error),
    });
  }
}
