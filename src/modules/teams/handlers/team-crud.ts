// Team CRUD Operations and Health
// Handles: GET/POST /, PUT/DELETE /:id, GET /health

import { Hono, type Context } from 'hono';
import { createContextLogger } from '@/utils/logger'

const log = createContextLogger('TeamCrud')

import { TeamService } from '@modules/teams/services/team-service';
import { TeamQRService } from '@modules/teams/services/qr-service';
import { announceTeamConversations, readTeamHoldings, releaseTeam } from '@modules/teams/services/team-release';
import { revalidateWebSocketAccess } from '@/services/websocket-access-revocation';
import { generateTeamQRCode } from '@/services/liff-qrcode-service';
import { HTTP_STATUS } from '@/constants/http-status';
import type {
  TeamListRequest,
  TeamCreateRequest,
  TeamUpdateRequest
} from '../types/team-types';
import type { DbUser } from '@/types';
import type { Bindings } from '@/types';
import { globalErrorHandler } from '@/core/error-handler';
import {
  jwtAuth,
  requireTeamRole,
  requireManagerOrAdmin,
  requireAdmin
} from '@/middleware/auth';
import { requireIntId, getValidatedParam } from '@/middleware/param-validator';
import { nowISO } from '@/utils/timestamp';
import { ActivityCapture, ACTIVITY_ACTIONS, RESOURCE_TYPES } from '@modules/activities';
import { teamContracts, type ContractResponse, type TeamApiDto } from '@shared/api-contracts';
import { contractJson } from '@/utils/api-contract-response';

const app = new Hono<{ Bindings: Bindings }>();

type TeamStateInput = {
  id: number;
  name?: string | null;
  description?: string | null;
  qrCode?: string | null;
  isActive?: boolean | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  deletedAt?: string | null;
};

function teamState(team: TeamStateInput) {
  return {
    id: team.id,
    name: team.name,
    description: team.description ?? null,
    qr_code: team.qrCode ?? null,
    is_active: team.isActive ? 1 : 0,
    created_at: team.createdAt,
    updated_at: team.updatedAt,
    deleted_at: team.deletedAt ?? null
  };
}

function toTeamApiDto(team: {
  id: number;
  name?: string | null;
  description?: string | null;
  qrCode?: string | null;
  lineUrl?: string | null;
  isActive?: boolean | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  memberCount?: number;
}): TeamApiDto {
  return {
    id: team.id,
    name: team.name || '',
    description: team.description ?? undefined,
    qrCode: team.qrCode ?? undefined,
    lineUrl: team.lineUrl ?? undefined,
    isActive: Boolean(team.isActive),
    createdAt: team.createdAt || nowISO(),
    updatedAt: team.updatedAt || nowISO(),
    memberCount: team.memberCount
  };
}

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

/**
 * The only team columns a supervisor may write. Everything else (deletedAt, qrCode, id, timestamps)
 * is dropped. Returns null when a field has the wrong type, the name is blank, or nothing is left.
 */
function pickTeamUpdate(body: unknown): TeamUpdateRequest | null {
  if (typeof body !== 'object' || body === null) { return null; }
  const { name, description, isActive } = body as Record<string, unknown>;
  const update: TeamUpdateRequest = {};
  if (name !== undefined) {
    if (typeof name !== 'string' || !name.trim()) { return null; }
    update.name = name;
  }
  if (description !== undefined) {
    if (typeof description !== 'string') { return null; }
    update.description = description;
  }
  if (isActive !== undefined) {
    if (typeof isActive !== 'boolean') { return null; }
    update.isActive = isActive;
  }
  return Object.keys(update).length > 0 ? update : null;
}

// ==================== Priority 5: SINGLE PARAMETERIZED (:id only) ====================

// Update team (requires 'supervisor' role in team)
app.put('/:id', jwtAuth, requireTeamRole('supervisor'), requireIntId(), async (c) => {
  try {
    const user = c.get('user');
    const teamId = getValidatedParam<number>(c, 'id');
    const body = pickTeamUpdate(await c.req.json());
    if (!body) {
      return c.json({
        success: false,
        error: '團隊資料格式不正確',
        timestamp: nowISO()
      }, HTTP_STATUS.BAD_REQUEST);
    }
    const teamService = new TeamService(c.env.DB, c.env);
    const existingTeam = await teamService.getTeam(teamId);
    if (!existingTeam) {
      return c.json({
        success: false,
        error: 'Team not found',
        timestamp: nowISO()
      }, HTTP_STATUS.NOT_FOUND);
    }
    const team = await teamService.updateTeam(teamId, body);

    const capture = new ActivityCapture(c.env.DB);
    await capture.logOnly(
      capture.buildReversibleLog({
        request: {
          ...activityMeta(c, user),
          action: ACTIVITY_ACTIONS.TEAM_UPDATE,
          resourceType: RESOURCE_TYPES.TEAM,
          resourceId: String(teamId),
          details: { teamName: team.name, updates: body }
        },
        restoreHandler: 'team.update',
        previousState: teamState(existingTeam),
        newState: teamState(team)
      })
    );

    return contractJson(c, teamContracts.updateTeam, {
      success: true,
      data: team,
      timestamp: nowISO()
    } as ContractResponse<typeof teamContracts.updateTeam>);
  } catch (error) {
    // Handle team not found
    if (error instanceof Error && error.message === 'Team not found after update') {
      return c.json({
        success: false,
        error: 'Team not found',
        timestamp: nowISO()
      }, HTTP_STATUS.NOT_FOUND);
    }

    return globalErrorHandler.handleError(c, error);
  }
});

// Delete team (soft delete, restorable from the activity log)
app.delete('/:id', jwtAuth, requireAdmin(), requireIntId(), async (c) => {
  try {
    const teamId = getValidatedParam<number>(c, 'id');
    const teamService = new TeamService(c.env.DB, c.env);

    const teamInfo = await teamService.getTeam(teamId);
    if (!teamInfo || teamInfo.deletedAt) {
      return c.json({
        success: false,
        error: 'Team not found',
        timestamp: nowISO()
      }, HTTP_STATUS.NOT_FOUND);
    }

    const user = c.get('user');
    const timestamp = nowISO();
    const team = teamState(teamInfo);
    const { members, conversations } = await readTeamHoldings(c.env.DB, teamId);
    const newState = {
      ...team,
      deleted_at: timestamp,
      updated_at: timestamp
    };
    const capture = new ActivityCapture(c.env.DB);
    await c.env.DB.batch([
      capture.buildReversibleLog({
        request: {
          ...activityMeta(c, user),
          action: ACTIVITY_ACTIONS.TEAM_DELETE,
          resourceType: RESOURCE_TYPES.TEAM,
          resourceId: String(teamId),
          details: { teamName: teamInfo.name, memberCount: members.length, conversationCount: conversations.length }
        },
        restoreHandler: 'team.delete',
        previousState: { ...team, members, conversations },
        newState
      }),
      c.env.DB
        .prepare(
          `UPDATE teams
           SET deleted_at = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .bind(timestamp, timestamp, teamId),
      ...releaseTeam(c.env.DB, teamId, members, timestamp)
    ]);

    await Promise.all(members.map(({ agentId }) => revalidateWebSocketAccess(c.env, 'user', agentId)));
    await announceTeamConversations(c.env, conversations, { id: teamId, name: teamInfo.name, assigned: false }, String(user.id));

    return contractJson(c, teamContracts.deleteTeam, {
      success: true,
      message: 'Team deleted successfully',
      timestamp: nowISO()
    } as ContractResponse<typeof teamContracts.deleteTeam>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

// ==================== Priority 6: WILDCARD (LAST!) ====================

// List teams
app.get('/', jwtAuth, async (c) => {
  try {
    const user = c.get('user');
    const includeInactive = c.req.query('includeInactive') === 'true';

    if (user.role === 'agent' && user.primaryTeamId) {
      const teamService = new TeamService(c.env.DB, c.env);
      const team = await teamService.getTeam(user.primaryTeamId);
      return contractJson(c, teamContracts.getTeams, {
        success: true,
        data: team ? [toTeamApiDto(team)] : [],
        timestamp: nowISO()
      } satisfies ContractResponse<typeof teamContracts.getTeams>);
    }

    const teamService = new TeamService(c.env.DB, c.env);
    const searchParam = c.req.query('search');
    const params: TeamListRequest = {
      page: parseInt(c.req.query('page') || '1'),
      limit: parseInt(c.req.query('limit') || '20'),
      includeInactive,
      ...(searchParam && { search: searchParam })
    };

    const result = await teamService.listTeams(params);

    log.info('Teams List Result:', {
      teamsCount: result.teams?.length || 0,
      teams: result.teams,
      pagination: result.pagination,
      user: { id: user.id, role: user.role, teamId: user.primaryTeamId }
    });

    return contractJson(c, teamContracts.getTeams, {
      success: true,
      data: result.teams.map(toTeamApiDto),
      pagination: {
        ...result.pagination,
        hasNext: result.pagination.page < result.pagination.totalPages,
        hasPrev: result.pagination.page > 1
      },
      timestamp: nowISO()
    } satisfies ContractResponse<typeof teamContracts.getTeams>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

// Create new team
app.post('/', jwtAuth, requireManagerOrAdmin(), async (c) => {
  try {
    const body = await c.req.json() as TeamCreateRequest;

    if (!body.name?.trim()) {
      return c.json({
        success: false,
        error: 'Team name is required'
      }, HTTP_STATUS.BAD_REQUEST);
    }

    const teamService = new TeamService(c.env.DB, c.env);
    const team = await teamService.createTeam(body);

    const user = c.get('user');
    const capture = new ActivityCapture(c.env.DB);
    await capture.logOnly(
      capture.buildReversibleLog({
        request: {
          ...activityMeta(c, user),
          action: ACTIVITY_ACTIONS.TEAM_CREATE,
          resourceType: RESOURCE_TYPES.TEAM,
          resourceId: String(team.id),
          details: { teamName: team.name, ...(team.description && { description: team.description }) }
        },
        restoreHandler: 'team.create',
        previousState: {
          id: team.id,
          deleted_at: null
        },
        // The QR code is generated right after this, so it is not something the admin set
        newState: { ...teamState(team), qr_code: undefined }
      })
    );

    const qrService = new TeamQRService(c.env.DB, c.env.CACHE, c.env.LINE_BOT_ID, c.env.FRONTEND_URL);

    // Run QR generation in parallel
    const [qrResult, liffQrResult] = await Promise.all([
      // Task 2: Pre-generate QR code
      qrService.generateTeamQRCode({
        teamId: team.id,
        campaignName: `${team.name} - \u9810\u8A2D QR \u78BC`,
        description: `\u5718\u968A ${team.name} \u81EA\u52D5\u751F\u6210QR \u78BC`
      }).catch(err => {
        log.error(`QR generation failed for team ${team.id}`, {}, err as Error);
        return null;
      }),
      // Task 3: Generate LIFF QR code
      generateTeamQRCode(team.id, team.name, c.env).catch(err => {
        log.error(`LIFF QR generation failed for team ${team.id}`, {}, err as Error);
        return { success: false, error: err.message };
      })
    ]);

    // Attach QR code to team response if generated successfully
    const teamWithQR = {
      ...team,
      ...(qrResult ? {
        qrCode: qrResult.qrCode,
        lineUrl: qrResult.lineUrl
      } : {}),
      ...(liffQrResult?.success && 'qrCodeId' in liffQrResult ? {
        liffQrCode: {
          id: liffQrResult.qrCodeId,
          liffUrl: liffQrResult.liffUrl,
          qrCodeUrl: liffQrResult.qrCodeUrl
        }
      } : {})
    };

    return contractJson(c, teamContracts.createTeam, {
      success: true,
      data: teamWithQR,
      timestamp: nowISO()
    } as ContractResponse<typeof teamContracts.createTeam>, HTTP_STATUS.CREATED);
  } catch (error) {
    if (error instanceof Error && error.message === 'DUPLICATE_QR_CODE') {
      return c.json({
        success: false,
        error: 'QR code already exists',
        timestamp: nowISO()
      }, HTTP_STATUS.CONFLICT);
    }

    if (error instanceof SyntaxError) {
      return c.json({
        success: false,
        error: 'Invalid JSON',
        timestamp: nowISO()
      }, HTTP_STATUS.BAD_REQUEST);
    }

    return globalErrorHandler.handleError(c, error);
  }
});

export default app;
