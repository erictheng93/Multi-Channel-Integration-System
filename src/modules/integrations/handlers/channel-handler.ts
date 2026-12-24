// Channel Integration Handler
// REST API endpoints for channel management

import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Bindings } from '@/types';
import { ChannelService } from '@modules/integrations/services/channel-service';
import type {
  ChannelConfigRequest,
  ChannelHealthStatus,
  ChannelStatistics,
  ChannelUpdateRequest,
  ChannelVerificationRequest
} from '../types/channel-types';
import { HTTP_STATUS } from '@/constants/http-status';
import { globalErrorHandler } from '@/core/error-handler';
import { requireIntId, getValidatedParam } from '@/middleware/param-validator';
import { parseChannelConfig, type ChannelIntegration } from '../types/channel-types';
import { ActivityService, ACTIVITY_ACTIONS, RESOURCE_TYPES } from '@modules/activities';
import { activityMeta } from '@modules/activities/utils/activity-meta';
import { diffChanges } from '@modules/activities/utils/diff-changes';
import { irreversibleDetails, reversibleDetails } from '@modules/activities/utils/reversible';
import {
  channelContracts,
  type ChannelHealthStatus as ContractChannelHealthStatus,
  type ChannelIntegration as ContractChannelIntegration,
  type ChannelStatistics as ContractChannelStatistics,
} from '@shared/api-contracts';
import { contractJson } from '@/utils/api-contract-response';
import { getChannelOverviews } from '../services/channel-overview-stats-service';
import { DEAD_LETTER_PAGE_SIZE, listDeadLetters, replayDeadLetters } from '@modules/queue/services/dead-letter-service';
import { requireAdmin } from '@/middleware/auth';

/**
 * Sanitize channel data for API responses — strip encrypted credentials JSON
 */
function sanitizeChannelForResponse(channel: ChannelIntegration): ContractChannelIntegration {
  const {
    credentials: _credentials,
    ...safe
  } = channel;
  // config_metadata is stored as JSON text; the contract (and the UI) expect an object
  return { ...safe, configMetadata: parseConfigMetadata(channel.configMetadata) } as unknown as ContractChannelIntegration;
}

/** The metadata the activity log may hold. Callers can store any other key, so its value may be a secret. */
function loggableMetadata(channel: ChannelIntegration) {
  const { name, description } = parseConfigMetadata(channel.configMetadata) ?? {};
  const text = (value: unknown) => typeof value === 'string' ? value : null;
  return { name: text(name), description: text(description) };
}

/** What the activity log may show of a channel: no credentials, no webhook config. */
function loggableChannel(channel: ChannelIntegration): Record<string, unknown> {
  const { channelId, pageId, phoneNumber, businessAccountId } = parseChannelConfig(channel.config);
  return {
    ...loggableMetadata(channel),
    isActive: channel.isActive, channelId, pageId, phoneNumber, businessAccountId
  };
}

/** What a restore writes back; credentials are never recorded, so changing them cannot be undone. */
function channelRestore(before: ChannelIntegration, previous: Partial<ChannelIntegration>, after: ChannelIntegration) {
  const state = (channel: ChannelIntegration) => ({
    isActive: Boolean(channel.isActive), config: channel.config ?? null, ...loggableMetadata(channel)
  });
  return reversibleDetails({
    restoreHandler: 'channel.update',
    previousState: { id: before.id, ...state({ ...before, ...previous }) },
    newState: state(after)
  });
}

function channelActivity(c: Context, channel: ChannelIntegration) {
  return {
    ...activityMeta(c),
    resourceType: RESOURCE_TYPES.INTEGRATION,
    resourceId: String(channel.id),
    details: {
      channelName: loggableMetadata(channel).name ?? undefined,
      platform: channel.platform,
      teamId: channel.teamId
    }
  };
}

function parseConfigMetadata(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const CHANNEL_NAME_MAX_LENGTH = 60;

/**
 * Normalise the optional display name (configMetadata.name): trimmed string, at most 60 chars.
 * Returns an error message when invalid, otherwise the metadata with a cleaned (or removed) name.
 */
function normalizeChannelMetadata(
  metadata: Record<string, unknown> | undefined
): { metadata: Record<string, unknown> | undefined } | { error: string } {
  if (!metadata || !('name' in metadata)) return { metadata };
  const { name, ...rest } = metadata;
  if (name === null || name === undefined || name === '') return { metadata: rest };
  if (typeof name !== 'string') return { error: 'Channel name must be a string' };
  const trimmed = name.trim();
  if (trimmed.length > CHANNEL_NAME_MAX_LENGTH) {
    return { error: `Channel name must be at most ${CHANNEL_NAME_MAX_LENGTH} characters` };
  }
  return { metadata: trimmed ? { ...rest, name: trimmed } : rest };
}

function toContractChannelStatistics(stats: ChannelStatistics): ContractChannelStatistics {
  return {
    ...stats,
    platform: stats.platform as ContractChannelStatistics['platform']
  };
}

function toContractChannelHealth(health: ChannelHealthStatus): ContractChannelHealthStatus {
  return {
    ...health,
    platform: health.platform as ContractChannelHealthStatus['platform']
  };
}

const channelHandler = new Hono<{ Bindings: Bindings }>();

/**
 * GET /api/channels/dead-letters
 * Inbound events that failed every retry (admin only: they are not scoped to a team)
 */
channelHandler.get('/dead-letters', requireAdmin(), async (c) => {
  try {
    return contractJson(c, channelContracts.listDeadLetters, { success: true, data: await listDeadLetters(c.env) });
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/** Cloudflare queue message ids; also keeps anything else out of the KV key */
const DEAD_LETTER_ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * POST /api/channels/dead-letters/replay
 * Put kept events back on the queue
 */
channelHandler.post('/dead-letters/replay', requireAdmin(), async (c) => {
  try {
    const body = await c.req.json<{ ids?: unknown } | null>().catch(() => null);
    const ids = body?.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > DEAD_LETTER_PAGE_SIZE
      || !ids.every((id): id is string => typeof id === 'string' && DEAD_LETTER_ID.test(id))) {
      return c.json({ success: false, error: `ids must be 1 to ${DEAD_LETTER_PAGE_SIZE} message ids` }, HTTP_STATUS.BAD_REQUEST);
    }
    const data = await replayDeadLetters(c.env, ids);
    if (data.replayed.length > 0) {
      await new ActivityService(c.env.DB).logActivity({
        ...activityMeta(c),
        action: ACTIVITY_ACTIONS.INBOUND_MESSAGES_REPLAY,
        resourceType: RESOURCE_TYPES.SYSTEM,
        details: { count: data.replayed.length }
      });
    }
    return contractJson(c, channelContracts.replayDeadLetters, { success: true, data });
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * GET /api/channels/:id/stats
 * Get channel statistics
 *
 * Route Order: Registered before /:id to prevent route interception
 */
channelHandler.get('/:id/stats', requireIntId(), async (c: Context) => {
  try {
    const user = c.get('user');
    const channelId = getValidatedParam<number>(c, 'id');
    if (!user || (user.role !== 'admin' && !user.primaryTeamId)) {
      return c.json({ error: 'Team ID not found in user context' }, HTTP_STATUS.BAD_REQUEST);
    }

    const channelService = new ChannelService(c.env as Bindings);
    const channel = await channelService.getChannel(channelId);

    if (!channel) {
      return c.json({ error: 'Channel not found' }, HTTP_STATUS.NOT_FOUND);
    }

    // Verify user has access to this channel
    if (user.role !== 'admin' && channel.teamId !== user.primaryTeamId) {
      return c.json({ error: 'Access denied' }, HTTP_STATUS.FORBIDDEN);
    }

    const stats = await channelService.getChannelStatistics(channelId);

    return contractJson(c, channelContracts.getStats, {
      success: true,
      data: toContractChannelStatistics(stats)
    });

  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * GET /api/channels/:id/health
 * Check channel health status
 *
 * Route Order: Registered before /:id to prevent route interception
 */
const HEALTH_CACHE_TTL_SECONDS = 60;

channelHandler.get('/:id/health', requireIntId(), async (c: Context) => {
  try {
    const user = c.get('user');
    const channelId = getValidatedParam<number>(c, 'id');
    if (!user || (user.role !== 'admin' && !user.primaryTeamId)) {
      return c.json({ error: 'Team ID not found in user context' }, HTTP_STATUS.BAD_REQUEST);
    }

    const channelService = new ChannelService(c.env as Bindings);
    const channel = await channelService.getChannel(channelId);

    if (!channel) {
      return c.json({ error: 'Channel not found' }, HTTP_STATUS.NOT_FOUND);
    }

    // Verify user has access to this channel
    if (user.role !== 'admin' && channel.teamId !== user.primaryTeamId) {
      return c.json({ error: 'Access denied' }, HTTP_STATUS.FORBIDDEN);
    }

    // Short KV cache so polling the health badge does not re-read the channel row on every hit
    const cacheKey = `channel-health:v1:${channelId}`;
    let health: ChannelHealthStatus | null = null;
    try {
      health = await (c.env as Bindings).CACHE?.get<ChannelHealthStatus>(cacheKey, 'json') ?? null;
    } catch {
      health = null;
    }
    if (!health) {
      health = await channelService.checkChannelHealth(channelId);
      try {
        await (c.env as Bindings).CACHE?.put(cacheKey, JSON.stringify(health), { expirationTtl: HEALTH_CACHE_TTL_SECONDS });
      } catch {
        // cache is best effort
      }
    }

    return contractJson(c, channelContracts.checkHealth, {
      success: true,
      data: toContractChannelHealth(health)
    });

  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * POST /api/channels/:id/verify
 * Verify channel configuration by testing API connectivity
 *
 * Route Order: Registered before /:id to prevent route interception
 */
channelHandler.post('/:id/verify', requireIntId(), async (c: Context) => {
  try {
    const user = c.get('user');
    const channelId = getValidatedParam<number>(c, 'id');
    if (!user || (user.role !== 'admin' && !user.primaryTeamId)) {
      return c.json({ error: 'Team ID not found in user context' }, HTTP_STATUS.BAD_REQUEST);
    }

    // Verification calls the platform API with the stored credential: admin only
    if (user.role !== 'admin') {
      return c.json({ success: false, error: 'Only administrators can verify channels' }, HTTP_STATUS.FORBIDDEN);
    }

    const channelService = new ChannelService(c.env as Bindings);
    const channel = await channelService.getChannel(channelId);

    if (!channel) {
      return c.json({ error: 'Channel not found' }, HTTP_STATUS.NOT_FOUND);
    }

    // Verify user has access to this channel
    if (user.role !== 'admin' && channel.teamId !== user.primaryTeamId) {
      return c.json({ error: 'Access denied' }, HTTP_STATUS.FORBIDDEN);
    }

    const body = await c.req.json().catch(() => ({})) as Partial<ChannelVerificationRequest>;

    const request: ChannelVerificationRequest = {
      channelId,
      testMessage: body.testMessage
    };

    const result = await channelService.verifyChannel(request);
    // A fresh verification changes the health picture; drop the cached copy
    await (c.env as Bindings).CACHE?.delete(`channel-health:v1:${channelId}`).catch(() => undefined);

    const statusCode = result.success ? HTTP_STATUS.OK : HTTP_STATUS.BAD_REQUEST;
    return contractJson(c, channelContracts.verify, result, statusCode);

  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * PUT /api/channels/:id
 * Update channel configuration
 */
channelHandler.put('/:id', requireIntId(), async (c: Context) => {
  try {
    const user = c.get('user');
    const channelId = getValidatedParam<number>(c, 'id');
    if (!user || (user.role !== 'admin' && !user.primaryTeamId)) {
      return c.json({ error: 'Team ID not found in user context' }, HTTP_STATUS.BAD_REQUEST);
    }

    // Only admin can update channels
    if (user.role !== 'admin') {
      return c.json({
        success: false,
        error: 'Only administrators can update channels'
      }, HTTP_STATUS.FORBIDDEN);
    }

    const channelService = new ChannelService(c.env as Bindings);
    const channel = await channelService.getChannel(channelId);

    if (!channel) {
      return c.json({ error: 'Channel not found' }, HTTP_STATUS.NOT_FOUND);
    }

    // Verify user has access to this channel
    if (user.role !== 'admin' && channel.teamId !== user.primaryTeamId) {
      return c.json({ error: 'Access denied' }, HTTP_STATUS.FORBIDDEN);
    }

    const body = await c.req.json() as Partial<ChannelUpdateRequest>;

    const normalizedUpdate = normalizeChannelMetadata(body.configMetadata);
    if ('error' in normalizedUpdate) {
      return c.json({ success: false, error: normalizedUpdate.error }, HTTP_STATUS.BAD_REQUEST);
    }
    // Merge into the stored metadata so editing the name does not drop other keys (e.g. description)
    const mergedMetadata = body.configMetadata === undefined
      ? undefined
      : { ...(parseConfigMetadata(channel.configMetadata) ?? {}), ...normalizedUpdate.metadata };
    if (mergedMetadata && body.configMetadata && 'name' in body.configMetadata && !normalizedUpdate.metadata?.name) {
      delete mergedMetadata.name;
    }

    const request: ChannelUpdateRequest = {
      channelId,
      lineConfig: body.lineConfig,
      facebookConfig: body.facebookConfig,
      whatsappConfig: body.whatsappConfig,
      isActive: body.isActive,
      configMetadata: mergedMetadata
    };

    const result = await channelService.updateChannel(request);

    if (!result.success) {
      return c.json(result, 400);
    }

    const after = result.data ?? channel;
    const credentialsSent = [
      body.lineConfig?.channelAccessToken, body.lineConfig?.channelSecret,
      body.facebookConfig?.accessToken, body.facebookConfig?.appSecret,
      body.whatsappConfig?.accessToken
    ].some(Boolean);
    const changes = [
      ...diffChanges(loggableChannel(channel), loggableChannel(after)),
      ...(credentialsSent ? [{ field: 'credentials', new: '已更新' }] : [])
    ];
    if (changes.length > 0) {
      const activity = channelActivity(c, after);
      await new ActivityService(c.env.DB).logActivity({
        ...activity,
        action: ACTIVITY_ACTIONS.INTEGRATION_UPDATE,
        details: {
          ...activity.details,
          changes,
          ...(credentialsSent
            ? irreversibleDetails('憑證已更換，系統不保存舊憑證')
            : channelRestore(channel, {}, after))
        }
      });
    }

    return contractJson(c, channelContracts.update, {
      ...result,
      data: result.data ? sanitizeChannelForResponse(result.data) : undefined
    });

  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * DELETE /api/channels/:id
 * Deactivate channel (soft delete)
 */
channelHandler.delete('/:id', requireIntId(), async (c: Context) => {
  try {
    const user = c.get('user');
    const channelId = getValidatedParam<number>(c, 'id');
    if (!user || (user.role !== 'admin' && !user.primaryTeamId)) {
      return c.json({ error: 'Team ID not found in user context' }, HTTP_STATUS.BAD_REQUEST);
    }

    // Only admin can deactivate channels
    if (user.role !== 'admin') {
      return c.json({
        success: false,
        error: 'Only administrators can deactivate channels'
      }, HTTP_STATUS.FORBIDDEN);
    }

    const channelService = new ChannelService(c.env as Bindings);
    const channel = await channelService.getChannel(channelId);

    if (!channel) {
      return c.json({ error: 'Channel not found' }, HTTP_STATUS.NOT_FOUND);
    }

    // Verify user has access to this channel
    if (user.role !== 'admin' && channel.teamId !== user.primaryTeamId) {
      return c.json({ error: 'Access denied' }, HTTP_STATUS.FORBIDDEN);
    }

    const success = await channelService.deactivateChannel(channelId);

    if (!success) {
      return c.json({
        success: false,
        error: 'Failed to deactivate channel'
      }, HTTP_STATUS.INTERNAL_SERVER_ERROR);
    }

    const activity = channelActivity(c, channel);
    await new ActivityService(c.env.DB).logActivity({
      ...activity,
      action: ACTIVITY_ACTIONS.INTEGRATION_DELETE,
      details: { ...activity.details, ...channelRestore(channel, {}, { ...channel, isActive: false }) }
    });

    return contractJson(c, channelContracts.delete, {
      success: true,
      data: { message: 'Channel deactivated successfully' },
      message: 'Channel deactivated successfully'
    });

  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * GET /api/channels
 * List all channels for the authenticated user's team
 */
channelHandler.get('/', async (c: Context) => {
  try {
    const user = c.get('user');

    if (!user) {
      return c.json({ error: 'Authentication required' }, HTTP_STATUS.UNAUTHORIZED);
    }

    // Admin users without teamId can access all channels or filter by teamId query param
    let teamId: number | undefined = user.primaryTeamId ?? undefined;

    if (!teamId && user.role === 'admin') {
      const teamIdParam = c.req.query('teamId');
      if (teamIdParam) {
        teamId = parseInt(teamIdParam);
        if (isNaN(teamId)) {
          return c.json({ error: 'Invalid teamId parameter' }, HTTP_STATUS.BAD_REQUEST);
        }
      }
      // If no teamId param provided, admin can see all channels (teamId will be undefined)
    } else if (!teamId) {
      // Non-admin users must have a teamId
      return c.json({ error: 'Team ID not found in user context' }, HTTP_STATUS.BAD_REQUEST);
    }

    const platform = c.req.query('platform') as 'line' | 'facebook' | 'whatsapp' | undefined;

    const channelService = new ChannelService(c.env as Bindings);
    const channels = await channelService.getChannelsByTeam(teamId, platform);

    const overviews = await getChannelOverviews(c.env as Bindings, channels.map(ch => ch.platform), user);

    return contractJson(c, channelContracts.list, {
      success: true,
      data: channels.map(ch => ({
        ...sanitizeChannelForResponse(ch),
        activity: overviews[ch.platform]?.activity ?? null,
        webhookHealth: overviews[ch.platform]?.webhookHealth
      })),
      count: channels.length
    });

  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

/**
 * POST /api/channels
 * Create a new channel integration
 */
channelHandler.post('/', async (c: Context) => {
  try {
    const user = c.get('user');

    if (!user) {
      return c.json({ error: 'Authentication required' }, HTTP_STATUS.UNAUTHORIZED);
    }

    // Only admin can create channels
    if (user.role !== 'admin') {
      return c.json({
        success: false,
        error: 'Only administrators can configure channels'
      }, HTTP_STATUS.FORBIDDEN);
    }

    const body = await c.req.json() as Partial<ChannelConfigRequest>;

    // Admin users can create channels for any team
    // Use user.primaryTeamId or require teamId in request body
    let teamId: number | undefined = user.primaryTeamId ?? undefined;

    if (!teamId) {
      // Admin without teamId must provide teamId in request
      if (body.teamId) {
        teamId = body.teamId;
      } else {
        return c.json({
          error: 'Team ID required - provide teamId in request body or user must have teamId'
        }, HTTP_STATUS.BAD_REQUEST);
      }
    }

    // Validate required fields
    if (!body.platform) {
      return c.json({ error: 'Platform is required' }, HTTP_STATUS.BAD_REQUEST);
    }

    if (!['line', 'facebook', 'whatsapp'].includes(body.platform)) {
      return c.json({ error: 'Invalid platform' }, HTTP_STATUS.BAD_REQUEST);
    }

    // Platform-specific validation
    if (body.platform === 'line') {
      if (!body.lineConfig) {
        return c.json({ error: 'LINE configuration is required' }, HTTP_STATUS.BAD_REQUEST);
      }
      if (!body.lineConfig.channelId || !body.lineConfig.channelAccessToken || !body.lineConfig.channelSecret) {
        return c.json({ error: 'LINE Channel ID, Access Token, and Secret are required' }, HTTP_STATUS.BAD_REQUEST);
      }
    } else if (body.platform === 'facebook') {
      if (!body.facebookConfig) {
        return c.json({ error: 'Facebook configuration is required' }, HTTP_STATUS.BAD_REQUEST);
      }
      if (!body.facebookConfig.pageId || !body.facebookConfig.accessToken || !body.facebookConfig.appSecret) {
        return c.json({ error: 'Facebook Page ID, Access Token, and App Secret are required' }, HTTP_STATUS.BAD_REQUEST);
      }
    } else if (body.platform === 'whatsapp') {
      if (!body.whatsappConfig) {
        return c.json({ error: 'WhatsApp configuration is required' }, HTTP_STATUS.BAD_REQUEST);
      }
      if (!body.whatsappConfig.phoneNumber || !body.whatsappConfig.businessAccountId || !body.whatsappConfig.accessToken) {
        return c.json({ error: 'WhatsApp Phone Number, Business Account ID, and Access Token are required' }, HTTP_STATUS.BAD_REQUEST);
      }
    }

    const normalizedCreate = normalizeChannelMetadata(body.configMetadata);
    if ('error' in normalizedCreate) {
      return c.json({ success: false, error: normalizedCreate.error }, HTTP_STATUS.BAD_REQUEST);
    }

    const request: ChannelConfigRequest = {
      platform: body.platform,
      teamId: teamId!, // Use calculated teamId (guaranteed non-null at this point)
      lineConfig: body.lineConfig,
      facebookConfig: body.facebookConfig,
      whatsappConfig: body.whatsappConfig,
      configMetadata: normalizedCreate.metadata
    };

    const channelService = new ChannelService(c.env as Bindings);
    const result = await channelService.createChannel(request);

    if (!result.success) {
      return c.json(result, 400);
    }

    if (!result.data) {
      return c.json({ success: false, error: 'Channel creation returned no data' }, HTTP_STATUS.INTERNAL_SERVER_ERROR);
    }

    const activityService = new ActivityService(c.env.DB);
    await activityService.logActivity({
      userId: String(user.id),
      userName: user.displayName || String(user.id),
      userRole: user.role,
      action: ACTIVITY_ACTIONS.INTEGRATION_CREATE,
      resourceType: RESOURCE_TYPES.INTEGRATION,
      resourceId: String(result.data.id),
      details: {
        platform: body.platform,
        teamId,
        channelId: result.data.id,
        // Undoing a creation deactivates the channel
        ...channelRestore(result.data, { isActive: false }, result.data)
      },
      ipAddress: c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For'),
      userAgent: c.req.header('User-Agent')
    });

    return contractJson(c, channelContracts.create, {
      success: true,
      data: sanitizeChannelForResponse(result.data),
      webhookUrl: result.webhookUrl ?? ''
    }, HTTP_STATUS.CREATED);

  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

export default channelHandler;
