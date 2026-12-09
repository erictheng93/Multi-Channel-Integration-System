// WebSocket conversation-access checks shared by the Worker and the DOs

import type { Bindings } from '../types';
import { canConversationBeAccessedBy } from './conversation-access';
import { getUserById, UserNotFoundError } from '@/utils/auth';

export class WebSocketAuthService {
  // ponytail: the challenge-response flow (challenge/HMAC/connection token) was
  // removed - no client ever produced a signature; sockets authenticate with the
  // HttpOnly access cookie in middleware/websocket-auth.ts.
  constructor(private env: Bindings) {}

  /**
   * Check if user has access to a conversation
   *
   * Shares the same access predicate as the realtime path
   * (canConversationBeAccessedBy): a single indexed lookup of the target
   * conversation instead of scanning every conversation the agent could see.
   */
  async authorizeConversationAccess(
    userId: string,
    userRole: string,
    conversationId: string,
    teamIds: number[] = []
  ): Promise<boolean> {
    // Admins have access to all conversations
    if (userRole === 'admin') {
      console.log(`[WebSocketAuth] Admin ${userId} granted access to conversation ${conversationId}`);
      return true;
    }

    try {
      const { allowed } = await canConversationBeAccessedBy(
        this.env,
        { userId, role: userRole, allowedTeamIds: teamIds },
        conversationId
      );

      if (allowed) {
        console.log(`[WebSocketAuth] Agent ${userId} granted access to conversation ${conversationId}`);
      } else {
        console.log(`[WebSocketAuth] Agent ${userId} denied access to conversation ${conversationId}`);
      }

      return allowed;
    } catch (error) {
      // Fail closed for this request only: a transient D1 error denies this
      // single upgrade attempt instead of throwing out of the auth middleware.
      console.error('[WebSocketAuth] Conversation access check failed:', error);
      return false;
    }
  }

  /**
   * Live check against current D1 account and team membership, for revoking
   * already-open sockets. Returns false only for a definite denial (missing,
   * inactive or deleted account, or no matching rule); throws when D1 cannot
   * answer so callers keep the socket and retry instead of mass-evicting.
   */
  /** Pass `knownUser` when checking many conversations for one user, to skip the per-call user lookup. */
  async hasLiveConversationAccess(
    userId: string,
    conversationId: string,
    knownUser?: Awaited<ReturnType<typeof getUserById>>
  ): Promise<boolean> {
    let user: Awaited<ReturnType<typeof getUserById>>;
    try {
      user = knownUser ?? await getUserById(this.env.DB, userId);
    } catch (error) {
      if (error instanceof UserNotFoundError) return false;
      throw error;
    }
    if (user.role === 'admin') return true;
    const { allowed } = await canConversationBeAccessedBy(
      this.env,
      { userId, role: user.role, allowedTeamIds: user.allowedTeamIds || [] },
      conversationId
    );
    return allowed;
  }
}
