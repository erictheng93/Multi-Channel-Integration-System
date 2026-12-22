// Agent Teams Handler
// 客服人員多團隊管理路由處理器
// Allows agents to belong to unlimited teams

import { Hono } from 'hono';
import { createContextLogger } from '@/utils/logger'

const log = createContextLogger('AgentTeams')

import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { Bindings } from '@/types';
import { AgentTeamsService, checkTeamRoleAssignment, authorizeMembershipMutation } from '@modules/teams/services/agent-teams-service';
import { jwtAuth, requireManagerOrAdmin, requireTeamAccess, requireTeamRole } from '@/middleware/auth';
import { requireIntId, getValidatedParam } from '@/middleware/param-validator';
import { ActivityService, ACTIVITY_ACTIONS, RESOURCE_TYPES } from '@/modules/activities';
import { trackMemberChanges } from '@modules/activities/services/member-changes';
import { triggerAgentRemovedFromTeamNotification, triggerTeamMemberChangeEvent } from '@/utils/notification-trigger';
import { blockSystemAgentTarget } from '@/middleware/block-system-agent';
import { teams, conversations, agents } from '@/db/schema';
import { HTTP_STATUS } from '@/constants/http-status';
import { globalErrorHandler } from '@/core/error-handler';
import { nowISO } from '@/utils/timestamp'
import { teamMembershipContracts, type ContractResponse } from '@shared/api-contracts';
import { contractJson } from '@/utils/api-contract-response';

const agentTeamsHandler = new Hono<{ Bindings: Bindings }>();
agentTeamsHandler.use('*', blockSystemAgentTarget());

// ============================================================
// IMPORTANT: Route Registration Order
// Static routes MUST be registered BEFORE parameterized routes
// to prevent route interception (e.g., "team" being treated as :agentId)
// ============================================================

/**
 * 獲取團隊的所有成員（包含多團隊資訊）
 * GET /api/teams/agent-teams/team/:teamId/members
 * NOTE: This route MUST be registered before /:agentId to prevent interception
 */
agentTeamsHandler.get('/team/:teamId/members', jwtAuth, requireIntId('teamId'), requireTeamAccess('teamId'), async (c) => {
  try {
    const teamId = getValidatedParam<number>(c, 'teamId');
    const service = new AgentTeamsService(c.env.DB, c.env);
    const members = await service.getTeamMembers(teamId);

    return contractJson(c, teamMembershipContracts.getTeamMembersWithTeams, {
      success: true,
      data: members,
      timestamp: nowISO()
    } as ContractResponse<typeof teamMembershipContracts.getTeamMembersWithTeams>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * 獲取客服所屬的所有團隊
 * GET /api/teams/agent-teams/:agentId
 */
agentTeamsHandler.get('/:agentId', jwtAuth, async (c) => {
  try {
    const user = c.get('user');
    const agentId = c.req.param('agentId')!;

    // Agents can view their own teams, admins can view anyone's teams
    if (user.role !== 'admin' && user.id !== agentId) {
      return c.json({
        success: false,
        error: 'Insufficient permissions to view agent teams'
      }, HTTP_STATUS.FORBIDDEN);
    }

    const service = new AgentTeamsService(c.env.DB, c.env);
    const teams = await service.getAgentTeams(agentId);

    return contractJson(c, teamMembershipContracts.getAgentTeams, {
      success: true,
      data: teams,
      timestamp: nowISO()
    } as ContractResponse<typeof teamMembershipContracts.getAgentTeams>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * 將客服加入團隊
 * POST /api/teams/agent-teams/:agentId/join
 */
agentTeamsHandler.post('/:agentId/join', jwtAuth, requireManagerOrAdmin(), async (c) => {
  try {
    const user = c.get('user');
    const agentId = c.req.param('agentId')!;
    const { teamId, roleInTeam, isPrimary } = await c.req.json<{
      teamId: number
      roleInTeam?: string
      isPrimary?: boolean
    }>();

    if (!teamId) {
      return c.json({
        success: false,
        error: 'teamId is required'
      }, HTTP_STATUS.BAD_REQUEST);
    }

    const service = new AgentTeamsService(c.env.DB, c.env);

    // Check if already a member
    const existingMembership = await service.getAgentTeamMembership(agentId, teamId);
    if (existingMembership) {
      return c.json({
        success: false,
        error: 'Agent is already a member of this team'
      }, HTTP_STATUS.CONFLICT);
    }

    const db = drizzle(c.env.DB);

    // Get team info for broadcasting
    const [teamInfo] = await db
      .select({ name: teams.name })
      .from(teams)
      .where(eq(teams.id, teamId))
      .limit(1);

    const teamName = teamInfo?.name || `Team ${teamId}`;

    // Get agent info for broadcasting
    const [agentInfo] = await db
      .select({ displayName: agents.displayName })
      .from(agents)
      .where(eq(agents.id, agentId))
      .limit(1);

    const agentName = agentInfo?.displayName || agentId;

    // Add to team
    const memberChanges = await trackMemberChanges(c.env.DB, [agentId]);
    const membership = await service.addAgentToTeam({
      agentId,
      teamId,
      roleInTeam: roleInTeam || 'member',
      isPrimary: isPrimary || false
    });

    // Get updated member count for broadcasting
    const teamMembers = await service.getTeamMembers(teamId);
    const memberCount = teamMembers.length;

    // Log activity
    const activityService = new ActivityService(c.env.DB);
    await activityService.logActivity({
      userId: String(user.id),
      userName: user.displayName || String(user.id),
      userRole: user.role,
      action: ACTIVITY_ACTIONS.MEMBER_ADD,
      resourceType: RESOURCE_TYPES.TEAM,
      resourceId: String(teamId),
      details: {
        addedAgentName: agentName,
        teamName,
        agentId,
        roleInTeam: membership.roleInTeam,
        isPrimary: membership.isPrimary,
        ...(await memberChanges())
      }
    });

    // Broadcast team member added event for real-time UI updates
    await triggerTeamMemberChangeEvent(c.env, {
      type: 'added',
      teamId,
      teamName,
      agentId,
      agentName,
      memberCount,
      changedBy: user.displayName || String(user.id)
    });

    log.info('Agent added to team with broadcast:', {
      agentId,
      teamId,
      teamName,
      memberCount
    });

    return contractJson(c, teamMembershipContracts.joinTeam, {
      success: true,
      data: membership,
      message: 'Agent added to team successfully',
      timestamp: nowISO()
    } as ContractResponse<typeof teamMembershipContracts.joinTeam>, HTTP_STATUS.CREATED);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * 批量將客服加入多個團隊
 * POST /api/teams/agent-teams/:agentId/join-multiple
 *
 * Phase 3 優化:
 * - Service 層使用批量 DB 操作 (2*N 查詢 → 2 查詢)
 * - 批量獲取團隊資訊和 memberCount (1 次查詢)
 * - 並行廣播所有 WebSocket 事件
 */
agentTeamsHandler.post('/:agentId/join-multiple', jwtAuth, requireManagerOrAdmin(), async (c) => {
  try {
    const user = c.get('user');
    const agentId = c.req.param('agentId')!;
    const { teamIds, roleInTeam } = await c.req.json<{ teamIds: number[]; roleInTeam?: string }>();

    if (!teamIds || !Array.isArray(teamIds) || teamIds.length === 0) {
      return c.json({
        success: false,
        error: 'teamIds array is required'
      }, HTTP_STATUS.BAD_REQUEST);
    }

    const db = drizzle(c.env.DB);
    const service = new AgentTeamsService(c.env.DB, c.env);

    // Phase 3: 使用批量 DB 操作
    const memberChanges = await trackMemberChanges(c.env.DB, [agentId]);
    const results = await service.addAgentToMultipleTeams(agentId, teamIds, roleInTeam || 'member');

    // Log activity
    const activityService = new ActivityService(c.env.DB);
    await activityService.logActivity({
      userId: String(user.id),
      userName: user.displayName || String(user.id),
      userRole: user.role,
      action: ACTIVITY_ACTIONS.MEMBER_ADD,
      resourceType: RESOURCE_TYPES.USER,
      resourceId: agentId,
      details: {
        teamIds: results.added,
        skipped: results.skipped,
        roleInTeam,
        ...(await memberChanges())
      }
    });

    // Phase 3: 批量 WebSocket 廣播
    if (results.added.length > 0) {
      try {
        // 批量獲取團隊資訊 (1 次查詢)
        const teamInfos = await db
          .select({ id: teams.id, name: teams.name })
          .from(teams)
          .where(inArray(teams.id, results.added));

        const teamNameMap = new Map(teamInfos.map(t => [t.id, t.name]));

        // 批量獲取 agent 名稱 (1 次查詢)
        const [agentInfo] = await db
          .select({ displayName: agents.displayName })
          .from(agents)
          .where(eq(agents.id, agentId))
          .limit(1);

        const agentName = agentInfo?.displayName || agentId;

        // 批量獲取 memberCount (1 次查詢)
        const memberCounts = await service.getTeamMemberCounts(results.added);

        // 並行廣播所有 WebSocket 事件
        const broadcastPromises = results.added.map(teamId =>
          triggerTeamMemberChangeEvent(c.env, {
            type: 'added',
            teamId,
            teamName: teamNameMap.get(teamId) || `Team ${teamId}`,
            agentId,
            agentName,
            memberCount: memberCounts.get(teamId) || 0,
            changedBy: user.displayName || String(user.id)
          })
        );

        // 不阻塞響應，並行執行廣播
        Promise.allSettled(broadcastPromises).then(broadcastResults => {
          const failed = broadcastResults.filter(r => r.status === 'rejected').length;
          if (failed > 0) {
            log.warn(`${failed}/${results.added.length} WebSocket broadcasts failed`);
          } else {
            log.info(`All ${results.added.length} WebSocket broadcasts succeeded`);
          }
        });

      } catch (broadcastError) {
        // 廣播失敗不影響主要操作
        log.warn('WebSocket broadcast error', { error: broadcastError instanceof Error ? broadcastError.message : String(broadcastError) });
      }
    }

    log.info('Agent added to multiple teams with batch optimization:', {
      agentId,
      added: results.added.length,
      skipped: results.skipped.length,
      errors: results.errors.length
    });

    return contractJson(c, teamMembershipContracts.joinMultipleTeams, {
      success: true,
      data: results,
      message: `Agent added to ${results.added.length} teams`,
      timestamp: nowISO()
    } as ContractResponse<typeof teamMembershipContracts.joinMultipleTeams>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * 從團隊移除客服
 * DELETE /api/teams/agent-teams/:agentId/leave/:teamId
 *
 * 移出後會：
 * 1. 發送 WebSocket 通知給被移出的客服
 * 2. 前端收到通知後刷新對話列表
 * 3. 如果客服正在查看該團隊的對話，前端會強制關閉
 */
// Phase 2 RBAC: requires 'lead' role in the target team
agentTeamsHandler.delete('/:agentId/leave/:teamId', jwtAuth, requireTeamRole('lead', 'teamId'), requireIntId('teamId'), async (c) => {
  try {
    const user = c.get('user');
    const agentId = c.req.param('agentId')!;
    const teamId = getValidatedParam<number>(c, 'teamId');
    const db = drizzle(c.env.DB);

    const denial = await authorizeMembershipMutation(
      new AgentTeamsService(c.env.DB, c.env), user, teamId, [agentId], { allowSelf: true }
    );
    if (denial) return c.json({ success: false, error: denial.error }, denial.status);

    // Step 1: Get team name for notification
    const [teamInfo] = await db
      .select({ name: teams.name })
      .from(teams)
      .where(eq(teams.id, teamId))
      .limit(1);

    const teamName = teamInfo?.name || `Team ${teamId}`;

    // Step 2: Get affected conversation IDs (conversations assigned to this team)
    // These are the conversations the agent will no longer be able to see
    const affectedConversations = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.assignedTeamId, teamId));

    const affectedConversationIds = affectedConversations.map(c => c.id);

    // Get agent info for broadcasting
    const [agentInfo] = await db
      .select({ displayName: agents.displayName })
      .from(agents)
      .where(eq(agents.id, agentId))
      .limit(1);

    const agentName = agentInfo?.displayName || agentId;

    // Step 3: Remove agent from team
    const service = new AgentTeamsService(c.env.DB, c.env);
    const memberChanges = await trackMemberChanges(c.env.DB, [agentId]);
    await service.removeAgentFromTeam(agentId, teamId);

    // Get updated member count for broadcasting
    const teamMembers = await service.getTeamMembers(teamId);
    const memberCount = teamMembers.length;

    // Step 4: Log activity
    const activityService = new ActivityService(c.env.DB);
    await activityService.logActivity({
      userId: String(user.id),
      userName: user.displayName || String(user.id),
      userRole: user.role,
      action: ACTIVITY_ACTIONS.MEMBER_REMOVE,
      resourceType: RESOURCE_TYPES.TEAM,
      resourceId: String(teamId),
      details: {
        removedAgentName: agentName,
        teamName,
        agentId,
        affectedConversationCount: affectedConversationIds.length,
        ...(await memberChanges())
      }
    });

    // Step 5: Send WebSocket notification to the removed agent
    // This triggers: 1) Toast notification 2) Conversation list refresh 3) Force close if viewing affected conversation
    await triggerAgentRemovedFromTeamNotification(c.env, {
      agentId,
      teamId,
      teamName,
      removedBy: user.displayName || String(user.id),
      affectedConversationIds
    });

    // Step 6: Broadcast team member removed event for real-time UI updates
    await triggerTeamMemberChangeEvent(c.env, {
      type: 'removed',
      teamId,
      teamName,
      agentId,
      agentName,
      memberCount,
      changedBy: user.displayName || String(user.id)
    });

    log.info('Agent removed from team with notification and broadcast:', {
      agentId,
      teamId,
      teamName,
      memberCount,
      removedBy: user.displayName,
      affectedConversationCount: affectedConversationIds.length
    });

    return contractJson(c, teamMembershipContracts.leaveTeam, {
      success: true,
      message: 'Agent removed from team successfully',
      timestamp: nowISO()
    } as ContractResponse<typeof teamMembershipContracts.leaveTeam>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * 更新客服在團隊中的角色
 * PUT /api/teams/agent-teams/:agentId/role/:teamId
 * Phase 2 RBAC: requires 'lead' role in the target team
 */
agentTeamsHandler.put('/:agentId/role/:teamId', jwtAuth, requireTeamRole('lead', 'teamId'), requireIntId('teamId'), async (c) => {
  try {
    const user = c.get('user');
    const agentId = c.req.param('agentId')!;
    const teamId = getValidatedParam<number>(c, 'teamId');
    const { roleInTeam, isPrimary } = await c.req.json<{ roleInTeam?: string; isPrimary?: boolean }>();
    const db = drizzle(c.env.DB);
    const service = new AgentTeamsService(c.env.DB, c.env);
    // Rank check for every change (role or primary): only members strictly below the caller.
    // A primary-only change on yourself is harmless, so it is allowed; a role change never is.
    const rankDenial = await authorizeMembershipMutation(
      service, user, teamId, [agentId], { allowSelf: roleInTeam === undefined }
    );
    if (rankDenial) return c.json({ success: false, error: rankDenial.error }, rankDenial.status);
    if (roleInTeam !== undefined) {
      const current = await service.getAgentTeamMembership(agentId, teamId);
      const denied = checkTeamRoleAssignment(user, teamId, roleInTeam, agentId, current?.roleInTeam);
      if (denied) {
        return c.json({ success: false, error: denied }, denied === 'Invalid roleInTeam' ? HTTP_STATUS.BAD_REQUEST : HTTP_STATUS.FORBIDDEN);
      }
    }
    const memberChanges = await trackMemberChanges(c.env.DB, [agentId]);
    const updated = await service.updateAgentTeamRole(agentId, teamId, { roleInTeam, isPrimary });

    // Fetch names for activity log
    const agentForLog = await db.select({ displayName: agents.displayName }).from(agents).where(eq(agents.id, agentId)).limit(1);
    const teamForLog = await db.select({ name: teams.name }).from(teams).where(eq(teams.id, Number(teamId))).limit(1);
    const agentDisplayName = agentForLog[0]?.displayName || agentId;
    const teamDisplayName = teamForLog[0]?.name || String(teamId);

    // Log activity
    const activityService = new ActivityService(c.env.DB);
    await activityService.logActivity({
      userId: String(user.id),
      userName: user.displayName || String(user.id),
      userRole: user.role,
      action: ACTIVITY_ACTIONS.USER_UPDATE,
      resourceType: RESOURCE_TYPES.TEAM,
      resourceId: String(teamId),
      details: {
        targetName: agentDisplayName,
        teamName: teamDisplayName,
        agentId,
        roleInTeam: updated.roleInTeam,
        isPrimary: updated.isPrimary,
        ...(await memberChanges())
      }
    });

    return contractJson(c, teamMembershipContracts.updateAgentTeamRole, {
      success: true,
      data: updated,
      message: 'Agent team role updated successfully',
      timestamp: nowISO()
    } as ContractResponse<typeof teamMembershipContracts.updateAgentTeamRole>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * 設定主要團隊
 * PUT /api/teams/agent-teams/:agentId/primary/:teamId
 * Phase 2 RBAC: requires 'lead' role in the target team
 */
agentTeamsHandler.put('/:agentId/primary/:teamId', jwtAuth, requireTeamRole('lead', 'teamId'), requireIntId('teamId'), async (c) => {
  try {
    const user = c.get('user');
    const agentId = c.req.param('agentId')!;
    const teamId = getValidatedParam<number>(c, 'teamId');
    const db = drizzle(c.env.DB);
    const service = new AgentTeamsService(c.env.DB, c.env);
    const denial = await authorizeMembershipMutation(service, user, teamId, [agentId], { allowSelf: true });
    if (denial) return c.json({ success: false, error: denial.error }, denial.status);
    const memberChanges = await trackMemberChanges(c.env.DB, [agentId]);
    await service.setPrimaryTeam(agentId, teamId);

    // Fetch names for activity log
    const agentForLog = await db.select({ displayName: agents.displayName }).from(agents).where(eq(agents.id, agentId)).limit(1);
    const teamForLog = await db.select({ name: teams.name }).from(teams).where(eq(teams.id, Number(teamId))).limit(1);

    // Log activity
    const activityService = new ActivityService(c.env.DB);
    await activityService.logActivity({
      userId: String(user.id),
      userName: user.displayName || String(user.id),
      userRole: user.role,
      action: ACTIVITY_ACTIONS.USER_UPDATE,
      resourceType: RESOURCE_TYPES.USER,
      resourceId: agentId,
      details: {
        targetName: agentForLog[0]?.displayName || agentId,
        teamName: teamForLog[0]?.name || String(teamId),
        primaryTeamId: teamId,
        ...(await memberChanges())
      }
    });

    return contractJson(c, teamMembershipContracts.setPrimaryTeam, {
      success: true,
      message: 'Primary team set successfully',
      timestamp: nowISO()
    } as ContractResponse<typeof teamMembershipContracts.setPrimaryTeam>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

export default agentTeamsHandler;
