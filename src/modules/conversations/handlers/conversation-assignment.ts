// 對話指派處理器
// Handles: POST /:id/assign, POST /:id/unassign, POST /:id/transfer, POST /:id/close, POST /:id/reopen

import { Hono, type Context } from 'hono';
import { HTTP_STATUS } from '@/constants/http-status';
import { globalErrorHandler } from '@/core/error-handler';
import { and, eq } from 'drizzle-orm';
import { createDbClient } from '@/db/drizzle-factory';
import { conversations, customers, teams, customerNameSql } from '@/db/schema';
import type { Bindings } from '@/types';
import { PermissionService } from '@/services/permission-service';
import { getConversationVisibilityCondition } from '@/services/conversation-visibility';
import { setConversationsClosed } from '../services/conversation-close-service';
import { jwtAuth } from '@/middleware/auth';
import { WebSocketBroadcastService } from '@/services/websocket-broadcast-service';
import { createContextLogger } from '@/utils/logger';
import { isLiveTeam } from '@/utils/live-team';
import { nowISO } from '@/utils/timestamp';
import { publicConversationColumns, toPublicConversation } from '../utils/public-columns';
import { ActivityCapture, ACTIVITY_ACTIONS, RESOURCE_TYPES } from '@modules/activities';
import type { DbUser } from '@/types';

const log = createContextLogger('ConversationAssignmentHandler');

type AssignedConversationResponse = Omit<typeof conversations.$inferSelect, 'lineReplyToken' | 'lineReplyTokenReceivedAt' | 'awaitingSince' | 'unreadFloorBeforeClose' | 'lastCustomerMessageAt' | 'lastAgentMessageAt'> & {
  assignedTeam?: typeof teams.$inferSelect;
  customer?: (typeof customers.$inferSelect & { name: string }) | undefined;
};

const conversationAssignmentHandler = new Hono<{ Bindings: Bindings }>();

type ActivityActor = Pick<DbUser, 'id' | 'displayName' | 'email' | 'role'> & {
  username?: string;
};

function activityMeta(c: Context, user: ActivityActor) {
  return {
    userId: String(user.id),
    userName: user.displayName || user.email || user.username || String(user.id),
    userRole: user.role,
    ipAddress: c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For'),
    userAgent: c.req.header('User-Agent')
  };
}

// Assign / unassign / transfer never reopen: closed stays closed, decided in SQL so a concurrent close is safe.
const KEEP_CLOSED_STATUS_SQL = "CASE WHEN status = 'closed' THEN status ELSE ? END";

/**
 * Goes right after the UPDATE in the same batch: if the row is closed, the activity logged just before says so,
 * and drops previousState.status so an undo restores the assignment without touching the status.
 */
function keepClosedInLog(db: D1Database, conversationId: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE activities
          SET details = json_set(json_remove(details, '$.previousState.status'), '$.newState.status', 'closed')
        WHERE id = last_insert_rowid()
          AND EXISTS (SELECT 1 FROM conversations WHERE id = ? AND status = 'closed')`
    )
    .bind(conversationId);
}

// 指派對話到團隊 (僅支援團隊指派，個人指派已移除)
conversationAssignmentHandler.post('/:id/assign', jwtAuth, async (c) => {
  try {
    const user = c.get('user');
    const conversationId = c.req.param('id')!;
    const { teamId, reason } = await c.req.json<{ teamId: number; reason?: string }>();
    // Note: userId removed - only team assignment is supported now

    // 檢查權限
    const hasPermission = await PermissionService.checkPermission(
      user.id,
      'conversation',
      'assign',
      undefined, // context
      c.env.DB // 傳入資料庫以正確檢查用戶角色
    );

    if (!hasPermission) {
      return c.json({ error: 'Permission denied' }, HTTP_STATUS.FORBIDDEN);
    }

    // Validate teamId is provided
    if (!teamId) {
      return c.json({ error: 'Team ID is required for assignment' }, HTTP_STATUS.BAD_REQUEST);
    }
    if (!await isLiveTeam(c.env.DB, teamId)) {
      return c.json({ error: 'Team not found' }, HTTP_STATUS.NOT_FOUND);
    }

    // 更新對話指派
    const drizzleDb = createDbClient(c.env.DB);
    const timestamp = nowISO();
    const previousState = await c.env.DB
      .prepare(
        `SELECT id, assigned_team_id, status, updated_at
         FROM conversations
         WHERE id = ?`
      )
      .bind(conversationId)
      .first<Record<string, unknown>>();

    if (!previousState) {
      return c.json({ error: 'Conversation not found' }, HTTP_STATUS.NOT_FOUND);
    }

    const teamInfoForLog = await drizzleDb
      .select({ name: teams.name })
      .from(teams)
      .where(eq(teams.id, teamId))
      .get();
    const assignedTeamName = teamInfoForLog?.name || null;

    const newState = {
      ...previousState,
      assigned_team_id: teamId,
      status: 'assigned',
      updated_at: timestamp
    };

    log.info('Assign API updating conversation', { conversationId, teamId });

    const capture = new ActivityCapture(c.env.DB);
    const statements = [
      capture.buildReversibleLog({
        request: {
          ...activityMeta(c, user),
          action: ACTIVITY_ACTIONS.CONVERSATION_ASSIGN,
          resourceType: RESOURCE_TYPES.CONVERSATION,
          resourceId: conversationId,
          details: { teamName: assignedTeamName || String(teamId), teamId, reason }
        },
        restoreHandler: 'conversation.assign',
        previousState,
        newState
      }),
      c.env.DB
        .prepare(
          `UPDATE conversations
           SET assigned_team_id = ?,
               status = ${KEEP_CLOSED_STATUS_SQL},
               updated_at = ?
           WHERE id = ?`
        )
        .bind(teamId, 'assigned', timestamp, conversationId),
      keepClosedInLog(c.env.DB, conversationId)
    ];

    log.debug('Assign API database batch prepared');

    // 記錄轉移歷史 (使用 Drizzle ORM)
    if (reason) {
      statements.push(
        c.env.DB
          .prepare(
            `INSERT INTO conversation_transfers
               (conversation_id, from_team_id, to_team_id, transfer_reason, transferred_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .bind(
            conversationId,
            previousState.assigned_team_id ?? null,
            teamId,
            reason,
            String(user.id),
            timestamp
          )
      );
    }

    await c.env.DB.batch(statements);

    log.debug('Assign API database batch completed');

    // Note: Individual agent notifications removed - only team assignment is supported now

    // FIX: 获取并返回完整的对话对象
    log.debug('Assign API fetching updated conversation with JOIN', {
      conversationId,
      expectedTeamId: teamId
    });

    const [updatedConversation] = await drizzleDb
      .select({ conversations: publicConversationColumns, teams, customers })
      .from(conversations)
      .leftJoin(teams, eq(conversations.assignedTeamId, teams.id))
      .leftJoin(customers, eq(conversations.customerId, customers.id))  //  FIX: Add customer JOIN
      .where(eq(conversations.id, conversationId))
      .limit(1);

    // WebSocket Broadcasting: Conversation Assignment
    try {

      const broadcastService = new WebSocketBroadcastService(c.env);
      await broadcastService.broadcastConversationEvent({
        type: 'conversation_assigned',
        conversationId,
        userId: String(user.id),
        data: {
          assignedTeamId: teamId,
          status: updatedConversation?.conversations.status,
          // Note: assignedUserId removed - only team assignment
          assignedTeamName,
          assignedBy: {
            id: user.id,
            name: user.displayName,
            role: user.role
          },
          reason,
          timestamp
        },
        priority: 'normal'
      });
      log.debug('WebSocket conversation assignment broadcasted', { assignedTeamName });
    } catch (broadcastError) {
      log.warn('WebSocket: Assignment broadcast failed, continuing with fallback', { error: broadcastError instanceof Error ? broadcastError.message : String(broadcastError) });
    }

    log.debug('Assign API JOIN query result', {
      hasResult: !!updatedConversation,
      hasConversation: !!updatedConversation?.conversations,
      hasTeam: !!updatedConversation?.teams,
      hasCustomer: !!updatedConversation?.customers,
      conversationId: updatedConversation?.conversations?.id,
      assignedTeamIdInDB: updatedConversation?.conversations?.assignedTeamId,
      teamId: updatedConversation?.teams?.id,
      teamName: updatedConversation?.teams?.name,
      customerId: updatedConversation?.customers?.id,
      customerName: updatedConversation?.customers?.displayName  //  FIX: Use displayName
    });

    if (!updatedConversation) {
      log.error('Assign API: Failed to retrieve updated conversation');
      return c.json({
        success: false,
        error: 'Failed to retrieve updated conversation'
      }, HTTP_STATUS.INTERNAL_SERVER_ERROR);
    }

    // 构建返回对象，確保 customer 對象包含 name 字段
    const conversationData: AssignedConversationResponse = {
      ...updatedConversation.conversations,
      assignedTeam: updatedConversation.teams || undefined,
      customer: updatedConversation.customers ? {
        ...updatedConversation.customers,
        name: updatedConversation.customers.customName
          ?? updatedConversation.customers.displayName
          ?? updatedConversation.customers.platformUserId
          ?? 'Unknown customer'  //  FIX: 添加 name 字段以匹配前端類型定義
      } : undefined
    };

    log.info('Assign API conversation assigned successfully', {
      id: conversationId,
      status: conversationData.status,
      assignedTeamId: conversationData.assignedTeamId,
      hasAssignedTeam: !!conversationData.assignedTeam,
      assignedTeamName: conversationData.assignedTeam?.name,
      hasCustomer: !!conversationData.customer,
      customerName: conversationData.customer?.displayName  //  FIX: Use displayName
    });

    return c.json({
      success: true,
      message: 'Conversation assigned successfully',
      data: conversationData,
      timestamp: nowISO()
    });

  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

// 取消指派對話
conversationAssignmentHandler.post('/:id/unassign', jwtAuth, async (c) => {
  try {
    const user = c.get('user');
    const conversationId = c.req.param('id')!;
    const { reason } = await c.req.json<{ reason?: string }>().catch(() => ({ reason: undefined }));

    // 檢查權限（需要 assign 權限才能取消指派）
    const hasPermission = await PermissionService.checkPermission(
      user.id,
      'conversation',
      'assign',
      undefined,
      c.env.DB
    );

    if (!hasPermission) {
      return c.json({ error: 'Permission denied' }, HTTP_STATUS.FORBIDDEN);
    }

    const drizzleDb = createDbClient(c.env.DB);

    // 檢查對話是否存在
    const [conversation] = await drizzleDb
      .select()
      .from(conversations)
      .leftJoin(teams, eq(conversations.assignedTeamId, teams.id))
      .where(eq(conversations.id, conversationId))
      .limit(1);

    if (!conversation || !conversation.conversations) {
      return c.json({ error: 'Conversation not found' }, HTTP_STATUS.NOT_FOUND);
    }

    // 檢查對話是否已指派 (只檢查團隊指派)
    const conv = conversation.conversations;
    if (!conv.assignedTeamId) {
      return c.json({ error: 'Conversation is not assigned' }, HTTP_STATUS.BAD_REQUEST);
    }

    // 記錄取消指派前的狀態 (只記錄團隊)
    const previousAssignment = {
      teamId: conv.assignedTeamId,
      teamName: conversation.teams?.name
    };

    log.info('Unassign API unassigning conversation', {
      conversationId,
      previousAssignment,
      unassignedBy: user.displayName || user.id
    });

    // 取消指派：清除 teamId 和 userId，將狀態改回 'open'
    const timestamp = nowISO();
    const previousState = {
      id: conv.id,
      assigned_team_id: conv.assignedTeamId,
      status: conv.status,
      updated_at: conv.updatedAt
    };
    const newState = {
      ...previousState,
      assigned_team_id: null,
      status: 'active',
      updated_at: timestamp
    };

    const capture = new ActivityCapture(c.env.DB);
    const statements = [
      capture.buildReversibleLog({
        request: {
          ...activityMeta(c, user),
          action: ACTIVITY_ACTIONS.CONVERSATION_UNASSIGN,
          resourceType: RESOURCE_TYPES.CONVERSATION,
          resourceId: conversationId,
          details: {
            previousTeamId: previousAssignment?.teamId,
            previousTeamName: previousAssignment?.teamName,
            reason
          }
        },
        restoreHandler: 'conversation.unassign',
        previousState,
        newState
      }),
      c.env.DB
        .prepare(
          `UPDATE conversations
           SET assigned_team_id = NULL,
               status = ${KEEP_CLOSED_STATUS_SQL},
               updated_at = ?
           WHERE id = ?`
        )
        .bind('active', timestamp, conversationId),
      keepClosedInLog(c.env.DB, conversationId)
    ];

    if (reason) {
      statements.push(
        c.env.DB
          .prepare(
            `INSERT INTO conversation_transfers
               (conversation_id, from_team_id, to_team_id, transfer_reason, transferred_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .bind(
            conversationId,
            previousAssignment.teamId || null,
            null,
            reason || '取消指派',
            String(user.id),
            timestamp
          )
      );
    }

    try {
      // 使用原始 SQL 执行 UPDATE（避免 Drizzle ORM 的 NULL 处理问题）
      // Note: assigned_user_id removed - only team assignment is supported now
      await c.env.DB.batch(statements);

      log.debug('Unassign API database UPDATE completed');
    } catch (dbError) {
      log.error('Unassign API: Database UPDATE failed', {
        error: dbError instanceof Error ? dbError.message : String(dbError),
        conversationId
      });
      throw dbError;
    }

    // 獲取並返回更新後的完整對話對象
    const [updatedConversation] = await drizzleDb
      .select({ conversations: publicConversationColumns, teams, customers })
      .from(conversations)
      .leftJoin(teams, eq(conversations.assignedTeamId, teams.id))
      .leftJoin(customers, eq(conversations.customerId, customers.id))
      .where(eq(conversations.id, conversationId))
      .limit(1);

    // WebSocket Broadcasting: Conversation Unassignment
    try {
      const broadcastService = new WebSocketBroadcastService(c.env);
      await broadcastService.broadcastConversationEvent({
        type: 'conversation_unassigned',
        conversationId,
        userId: String(user.id),
        data: {
          previousTeamId: previousAssignment.teamId,
          previousTeamName: previousAssignment.teamName,
          status: updatedConversation?.conversations.status,
          // Note: previousUserId removed - only team assignment is supported now
          unassignedBy: {
            id: user.id,
            name: user.displayName,
            role: user.role
          },
          reason: reason || '取消指派',
          timestamp
        },
        priority: 'high'
      });
      log.debug('WebSocket conversation unassignment broadcasted');
    } catch (broadcastError) {
      log.warn('WebSocket: Unassignment broadcast failed, continuing', { error: broadcastError instanceof Error ? broadcastError.message : String(broadcastError) });
    }

    const conversationData: unknown = {
      ...updatedConversation?.conversations,
      assignedTeam: updatedConversation?.teams || undefined,
      customer: updatedConversation?.customers ? {
        id: updatedConversation.customers.id,
        name: updatedConversation.customers.customName ?? updatedConversation.customers.displayName,
        displayName: updatedConversation.customers.customName ?? updatedConversation.customers.displayName,
        platformName: updatedConversation.customers.displayName,
        customName: updatedConversation.customers.customName ?? null,
        platformUserId: updatedConversation.customers.platformUserId,
        platform: updatedConversation.customers.platform,
        avatarUrl: updatedConversation.customers.avatarUrl,
        createdAt: updatedConversation.customers.createdAt
      } : undefined
    };

    log.info('Unassign API conversation unassigned successfully');

    return c.json({
      success: true,
      message: 'Conversation unassigned successfully',
      data: conversationData,
      timestamp: nowISO()
    });

  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

// 轉移對話 (僅支援團隊間轉移，個人轉移已移除)
conversationAssignmentHandler.post('/:id/transfer', jwtAuth, async (c) => {
  try {
    const user = c.get('user');
    const conversationId = c.req.param('id')!;
    const { fromTeamId, toTeamId, reason } = await c.req.json<{
      fromTeamId: number
      toTeamId: number
      reason?: string
    }>();
    // Note: fromUserId and toUserId removed - only team-based transfer is supported now

    // 檢查權限：使用 JWT 中的角色直接判斷（更可靠）
    // 管理員可以轉指派任何對話，普通客服需要額外檢查
    const userRole = user.role;

    if (userRole !== 'admin') {
      // 非管理員：檢查是否有權限操作此對話
      const hasPermission = await PermissionService.checkPermission(
        user.id,
        'conversation',
        'assign',  // 使用 assign 權限，因為 transfer 本質上是一種特殊的 assign
        undefined,
        c.env.DB
      );

      if (!hasPermission) {
        return c.json({ error: 'Permission denied' }, HTTP_STATUS.FORBIDDEN);
      }
    }

    // Validate toTeamId is provided
    if (!toTeamId) {
      return c.json({ error: 'Target team ID is required for transfer' }, HTTP_STATUS.BAD_REQUEST);
    }
    if (!await isLiveTeam(c.env.DB, toTeamId)) {
      return c.json({ error: 'Team not found' }, HTTP_STATUS.NOT_FOUND);
    }

    // Admin 直接通過權限檢查

    const drizzleDb = createDbClient(c.env.DB);
    const timestamp = nowISO();

    // 抓取轉移前狀態（給 reversible activity log 使用）
    const previousState = await c.env.DB
      .prepare(
        `SELECT id, assigned_team_id, status, updated_at
         FROM conversations
         WHERE id = ?`
      )
      .bind(conversationId)
      .first<Record<string, unknown>>();

    if (!previousState) {
      return c.json({ error: 'Conversation not found' }, HTTP_STATUS.NOT_FOUND);
    }

    // 預先抓取 from/to 團隊名稱（給 activity log details 與 WebSocket broadcast 共用）
    const [fromTeamForLog, toTeamForLog] = await Promise.all([
      fromTeamId
        ? drizzleDb.select({ name: teams.name }).from(teams).where(eq(teams.id, fromTeamId)).limit(1)
        : Promise.resolve([] as Array<{ name: string }>),
      drizzleDb.select({ name: teams.name }).from(teams).where(eq(teams.id, toTeamId)).limit(1)
    ]);
    const fromTeamDisplayName = fromTeamForLog[0]?.name || (fromTeamId ? String(fromTeamId) : null);
    const toTeamDisplayName = toTeamForLog[0]?.name || String(toTeamId);

    const newState = {
      ...previousState,
      assigned_team_id: toTeamId,
      status: 'active',
      updated_at: timestamp
    };

    log.info('Transfer API updating conversation', { conversationId, fromTeamId, toTeamId });

    const capture = new ActivityCapture(c.env.DB);
    const statements = [
      capture.buildReversibleLog({
        request: {
          ...activityMeta(c, user),
          action: ACTIVITY_ACTIONS.CONVERSATION_TRANSFER,
          resourceType: RESOURCE_TYPES.CONVERSATION,
          resourceId: conversationId,
          details: {
            fromTeamName: fromTeamDisplayName,
            toTeamName: toTeamDisplayName,
            fromTeamId: fromTeamId ?? null,
            toTeamId,
            reason
          }
        },
        restoreHandler: 'conversation.transfer',
        previousState,
        newState
      }),
      c.env.DB
        .prepare(
          `UPDATE conversations
           SET assigned_team_id = ?,
               status = ${KEEP_CLOSED_STATUS_SQL},
               updated_at = ?
           WHERE id = ?`
        )
        .bind(toTeamId, 'active', timestamp, conversationId),
      keepClosedInLog(c.env.DB, conversationId),
      c.env.DB
        .prepare(
          `INSERT INTO conversation_transfers
             (conversation_id, from_team_id, to_team_id, transfer_reason, transferred_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(
          conversationId,
          fromTeamId ?? null,
          toTeamId,
          reason ?? null,
          String(user.id),
          timestamp
        )
    ];

    await c.env.DB.batch(statements);

    log.debug('Transfer API database batch completed', { conversationId });

    // WebSocket Broadcasting: Dual-Team Conversation Transfer
    // Uses new broadcastConversationTransferred() for proper team-scoped notifications
    try {
      const broadcastService = new WebSocketBroadcastService(c.env);

      // Fetch conversation details for broadcast payload (team-based only)
      const conversationDetails = await drizzleDb
        .select({
          id: conversations.id,
          customerId: conversations.customerId,
          customerName: customerNameSql,
          customName: customers.customName,           // nickname editor seeds from this
          platformName: customers.displayName,        // header shows the platform name beside a nickname
          platformUserId: customers.platformUserId,  // LINE user id (U...) — needed for customer card
          avatarUrl: customers.avatarUrl,             // avatar lost on transfer without this
          platform: customers.platform,  // platform is from customers table
          status: conversations.status,
          lastMessageAt: conversations.lastMessageAt
          // Note: assignedUserId/assignedAgentName removed - only team assignment is supported
        })
        .from(conversations)
        .leftJoin(customers, eq(conversations.customerId, customers.id))
        .where(eq(conversations.id, conversationId))
        .get();

      // Reuse pre-fetched team names for broadcast
      const fromTeamInfo = fromTeamForLog[0] ? { name: fromTeamForLog[0].name } : null;
      const toTeamInfo = toTeamForLog[0] ? { name: toTeamForLog[0].name } : null;

      // Use new dual-team broadcast method
      const broadcastResults = await broadcastService.broadcastConversationTransferred({
        conversationId,
        fromTeamId: fromTeamId || null,
        toTeamId: toTeamId,
        fromTeamName: fromTeamInfo?.name,
        toTeamName: toTeamInfo?.name,
        conversation: {
          id: conversationId,
          customerId: conversationDetails?.customerId || undefined,
          customerName: conversationDetails?.customerName || '未知客戶',
          customName: conversationDetails?.customName ?? null,
          platformName: conversationDetails?.platformName ?? null,
          platformUserId: conversationDetails?.platformUserId || undefined,
          avatarUrl: conversationDetails?.avatarUrl || undefined,
          platform: conversationDetails?.platform || undefined,
          status: conversationDetails?.status || 'active',
          lastMessage: conversationDetails?.lastMessageAt ? {
            content: undefined,  // Content not needed for transfer notification
            timestamp: new Date(conversationDetails.lastMessageAt).getTime()
          } : undefined,
          unreadCount: 0,  // Will be recalculated by the receiving team
          // Note: assignedAgent/assignedAgentId removed - only team assignment is supported
          // Include target team info
          assignedTeamId: toTeamId,
          assignedTeam: toTeamId ? {
            id: toTeamId,
            name: toTeamInfo?.name || `Team ${toTeamId}`
          } : undefined
        },
        transferredBy: {
          id: String(user.id),
          name: user.displayName || 'Unknown'
        },
        reason
      });

      log.debug('WebSocket dual-team transfer broadcasted', {
        conversationId,
        fromTeamId,
        toTeamId,
        results: broadcastResults
      });
    } catch (broadcastError) {
      log.warn('WebSocket: Transfer broadcast failed, continuing', {
        error: broadcastError instanceof Error ? broadcastError.message : String(broadcastError)
      });
    }

    // Note: Individual agent notifications removed - only team-based transfer is supported now
    // Team members will receive notifications via WebSocket broadcast

    return c.json({
      success: true,
      message: 'Conversation transferred successfully',
      timestamp: nowISO()
    });

  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

// 結案 / 重新開啟：看得到此對話的客服都能操作（可見性規則同列表），不需要 assign 權限
async function setConversationClosed(c: Context<{ Bindings: Bindings }>, closed: boolean) {
  try {
    const user = c.get('user');
    const conversationId = c.req.param('id')!;
    const drizzleDb = createDbClient(c.env.DB);

    const [conv] = await drizzleDb
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), getConversationVisibilityCondition(user)))
      .limit(1);

    if (!conv) {
      return c.json({ error: 'Conversation not found' }, HTTP_STATUS.NOT_FOUND);
    }

    await setConversationsClosed(c.env, activityMeta(c, user), [conv], closed);
    // 一律重讀：結案會清除待回覆標記、重新開啟會還原它，conv 是變更前的快照；
    // 已是目標狀態或被並行請求搶先改動時，也回傳實際狀態。
    const [fresh] = await drizzleDb.select().from(conversations).where(eq(conversations.id, conv.id)).limit(1);
    return c.json({ success: true, data: { ...toPublicConversation(fresh ?? conv), awaitingSince: (fresh ?? conv).awaitingSince ?? null }, timestamp: nowISO() });
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
}

conversationAssignmentHandler.post('/:id/close', jwtAuth, (c) => setConversationClosed(c, true));
conversationAssignmentHandler.post('/:id/reopen', jwtAuth, (c) => setConversationClosed(c, false));

export default conversationAssignmentHandler;
