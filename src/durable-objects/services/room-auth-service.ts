// Room Auth Service
// JWT verification for ConversationRoom WebSocket upgrades

import type { RoomContext, RoomHelpers } from './room-helpers';
import { testSafeLog, testSafeError, getEmojiPrefix } from '../../utils/test-logger';
import { assertAccessTokenClaims } from '@/utils/auth-jwt';

interface RoomAuthEnv {
  JWT_SECRET: string;
}

/**
 * Authenticates ConversationRoom WebSocket upgrades from the access token the
 * Worker forwards (it already ran the full validateAccessToken on the same
 * cookie). The old challenge-response flow was removed: its /challenge
 * endpoint had no caller and no client ever produced a signature.
 */
export class RoomAuthService {
  constructor(
    private ctx: RoomContext,
    _helpers: RoomHelpers
  ) {}

  private get env(): RoomAuthEnv {
    return this.ctx.env as RoomAuthEnv;
  }

  async authenticateFullMode(url: URL, _request: Request): Promise<{
    success: boolean;
    userId?: string;
    role?: string;
    error?: string;
    status?: number;
  }> {
    const token = url.searchParams.get('token');
    if (!token) {
      return { success: false, error: 'Missing authentication token', status: 400 };
    }

    try {
      const { verifyJWT } = await import('../../utils/auth');
      if (!this.env.JWT_SECRET) {
        throw new Error('JWT_SECRET environment variable is required');
      }
      const payload = await verifyJWT(token, this.env.JWT_SECRET);
      assertAccessTokenClaims(payload);

      testSafeLog(`${getEmojiPrefix('CHECK')}[ConversationRoom] Token valid for user ${payload.userId} with role ${payload.role}`);
      return {
        success: true,
        userId: String(payload.userId),
        role: payload.role
      };
    } catch (error) {
      testSafeError(`${getEmojiPrefix('ERROR')}[ConversationRoom] Token validation failed:`, error);
      return { success: false, error: 'Unauthorized - Invalid token', status: 401 };
    }
  }
}
