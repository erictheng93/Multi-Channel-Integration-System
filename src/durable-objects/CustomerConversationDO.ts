// CustomerConversationDO - Simplified WebSocket Management for Customer Conversations
// Inspired by Chat Project's AuthorizationDurableObject
// Manages WebSocket connections and real-time broadcasting for single customer conversations

import { DurableObject } from 'cloudflare:workers';
import type { Bindings } from '../types';
import { nowMs } from '@/utils/timestamp'
import { WebSocketAuthService } from '@/services/websocket-auth-service'
import { isIssuedBeforeTokenEpoch } from '@/utils/auth-jwt'

/**
 * Session data structure for validation
 */
interface SessionData {
  userId: string;
  displayName: string;
  role?: 'admin' | 'agent' | 'customer';
  expiresAt: number;
}

/**
 * Session validation result
 */
interface SessionValidationResult {
  valid: boolean;
  session?: SessionData;
  error?: string;
}

interface CustomerMessageNotification {
  id?: string;
  content?: unknown;
  messageType?: string;
  senderType?: string;
  senderId?: string;
  platform?: string;
}

interface CustomerMessageUpdateNotification {
  file_attachments?: unknown[];
  deliveryStatus?: 'sent' | 'failed' | 'partial';
  isSent?: boolean;
  platformMessageId?: string | null;
  isRecalled?: boolean;
  recalledAt?: string;
  timestamp?: string;
  error?: string;
}

/**
 * Connection info - stores WebSocket and associated user data
 * FIX: Now using connectionId as key to support multiple connections per user
 */
interface ConnectionInfo {
  socket: WebSocket;
  userId: string;
  displayName: string;
  role: string;
  conversationId: string;
  connectedAt: number;
  /** Access-token expiry, seconds since epoch (absent for legacy sockets). */
  tokenExp?: number;
  /** Access-token identity, so the periodic re-check sees logout / password change (absent for legacy sockets). */
  token?: SocketToken;
}

interface SocketToken {
  jti: string;
  iat?: number;
  iatMs?: number;
}

interface ConnectionAttachment {
  connectionId: string;
  userId: string;
  displayName: string;
  role: string;
  conversationId: string;
  connectedAt: number;
  tokenExp?: number;
  token?: SocketToken;
}

/**
 * CustomerConversationDO
 *
 * Purpose: Manage WebSocket connections for a single customer conversation
 * Responsibilities:
 * 1. WebSocket connection lifecycle management
 * 2. Real-time message broadcasting to all connected agents
 * 3. Agent presence tracking (online/offline)
 * 4. Connection cleanup and error handling
 *
 * Architecture Pattern (from Chat Project):
 * - One DO instance per conversation (identified by conversationId)
 * -  FIX: Map<connectionId, ConnectionInfo> for connection tracking
 * - Supports multiple connections from the same user (different tabs/browsers)
 * - Direct broadcasting (no intermediate hops)
 * - Auto-cleanup on disconnect
 */
const MAX_ACCESS_CHECK_RETRIES = 5;

export class CustomerConversationDO extends DurableObject<Bindings> {
  // FIX: Changed from Map<userId, WebSocket> to Map<connectionId, ConnectionInfo>
  // This allows multiple connections from the same user (e.g., multiple browser tabs)
  private connections = new Map<string, ConnectionInfo>();
  private conversationId: string = '';
  private accessCheckDeadline: number | null = null;
  private readonly ready: Promise<void>;

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.restoreConnectionsFromHibernation();
    // Re-derive the alarm only from stored work (open sockets / saved deadline); never arm unconditionally.
    this.ready = Promise.resolve(this.ctx.storage.get<number>('accessCheckDeadline'))
      .then(async (deadline) => {
        this.accessCheckDeadline = deadline ?? null;
        await this.scheduleAlarm();
      })
      .catch(error => console.error('[CustomerConversationDO] Initial alarm scheduling failed:', error));
    console.log('[CustomerConversationDO] Initialized');
  }

  /**
   * Generate a unique connection ID
   */
  private generateConnectionId(): string {
    return crypto.randomUUID();
  }

  private isConnectionAttachment(value: unknown): value is ConnectionAttachment {
    if (!value || typeof value !== 'object') {
      return false;
    }

    const attachment = value as Partial<ConnectionAttachment>;
    return typeof attachment.connectionId === 'string'
      && typeof attachment.userId === 'string'
      && typeof attachment.displayName === 'string'
      && typeof attachment.role === 'string'
      && typeof attachment.conversationId === 'string'
      && typeof attachment.connectedAt === 'number';
  }

  private restoreConnectionsFromHibernation(): void {
    this.connections.clear();

    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment();
      if (!this.isConnectionAttachment(attachment)) {
        continue;
      }

      this.connections.set(attachment.connectionId, {
        socket,
        userId: attachment.userId,
        displayName: attachment.displayName,
        role: attachment.role,
        conversationId: attachment.conversationId,
        connectedAt: attachment.connectedAt,
        tokenExp: attachment.tokenExp,
        token: attachment.token
      });

      if (!this.conversationId) {
        this.conversationId = attachment.conversationId;
      }
    }
  }

  private refreshHibernatedConnections(): void {
    this.restoreConnectionsFromHibernation();
  }

  private createConnectionAttachment(
    connectionId: string,
    userId: string,
    displayName: string,
    role: string,
    conversationId: string,
    connectedAt: number,
    tokenExp?: number,
    token?: SocketToken
  ): ConnectionAttachment {
    return {
      connectionId,
      userId,
      displayName,
      role,
      conversationId,
      connectedAt,
      tokenExp,
      token
    };
  }

  private addHibernatableConnection(socket: WebSocket, attachment: ConnectionAttachment): void {
    this.ctx.acceptWebSocket(socket, [attachment.userId, attachment.conversationId]);
    socket.serializeAttachment(attachment);
    this.connections.set(attachment.connectionId, {
      socket,
      userId: attachment.userId,
      displayName: attachment.displayName,
      role: attachment.role,
      conversationId: attachment.conversationId,
      connectedAt: attachment.connectedAt,
      tokenExp: attachment.tokenExp,
      token: attachment.token
    });
  }

  /**
   * Validate session against KV store
   * Uses the same session key format as KVSessionService
   */
  private async validateSession(sessionId: string): Promise<SessionValidationResult> {
    if (!sessionId) {
      return { valid: false, error: 'Session ID is required' };
    }

    try {
      const sessionKey = `session:${sessionId}`;
      const sessionData = await this.env.SESSIONS.get(sessionKey, 'text');

      if (!sessionData) {
        return { valid: false, error: 'Session not found' };
      }

      const session: SessionData = JSON.parse(sessionData);

      // Check expiration
      if (session.expiresAt < nowMs()) {
        return { valid: false, error: 'Session expired' };
      }

      return { valid: true, session };
    } catch (error) {
      console.error('[CustomerConversationDO] Session validation error:', error);
      return { valid: false, error: 'Invalid session format' };
    }
  }

  /**
   * Handle incoming HTTP requests
   * Routes:
   * - /ws - WebSocket upgrade endpoint
   * - /notify-message - Notify about new message (for broadcasting)
   */
  // P2-6: Added override modifier for strict mode compliance
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // WebSocket upgrade endpoint
    if (url.pathname === '/ws') {
      if (request.headers.get('upgrade') === 'websocket') {
        const sessionId = url.searchParams.get('sessionId') ?? '';
        const conversationId = url.searchParams.get('conversationId') ?? '';

        // Check if user was already validated by index.ts (preferred path)
        const validated = url.searchParams.get('validated') === 'true';
        const validatedUserId = url.searchParams.get('validatedUserId');
        const validatedRole = url.searchParams.get('validatedRole');
        const validatedDisplayName = url.searchParams.get('validatedDisplayName');
        const tokenExp = Number(url.searchParams.get('tokenExp'));
        const tokenExpiresAt = Number.isFinite(tokenExp) && tokenExp > 0 ? tokenExp : undefined;
        const tokenJti = url.searchParams.get('tokenJti');
        const positive = (name: string) => {
          const v = Number(url.searchParams.get(name));
          return Number.isFinite(v) && v > 0 ? v : undefined;
        };
        const token = tokenJti ? { jti: tokenJti, iat: positive('tokenIat'), iatMs: positive('tokenIatMs') } : undefined;

        this.conversationId = conversationId;

        // If already validated by index.ts, skip redundant KV validation
        if (validated && validatedUserId) {
          return this.clientConnectedValidated(
            validatedUserId,
            validatedRole || 'agent',
            validatedDisplayName || 'User',
            conversationId,
            tokenExpiresAt,
            token
          );
        }

        // Fallback: validate session if not pre-validated (for direct DO access)
        return this.clientConnected(sessionId, conversationId);
      }
      return new Response('Expected WebSocket', { status: 400 });
    }

    if (url.pathname === '/evict') {
      return this.handleEvict(request);
    }

    // Notify about new message endpoint (called by CustomerMessageDO)
    if (url.pathname === '/notify-message' && request.method === 'POST') {
      try {
        this.refreshHibernatedConnections();

        const { conversationId, message } = await request.json() as {
          conversationId: string;
          message: CustomerMessageNotification;
        };

        // DEBUG: Log detailed connection info
        const connectionDetails = this.getConnectionDetails();
        console.log(`[CustomerConversationDO] Received notify-message request:`, {
          conversationId,
          messageId: message?.id,
          doConversationId: this.conversationId,
          totalConnections: this.connections.size,
          connectionDetails: connectionDetails
        });

        await this.notifyNewMessage(conversationId, message);

        // DEBUG: Return connection info in response
        return new Response(JSON.stringify({
          success: true,
          debug: {
            totalConnections: this.connections.size,
            connectedUsers: this.getConnectedUsers(),
            doConversationId: this.conversationId
          }
        }), {
          headers: { 'Content-Type': 'application/json' }
        });
      } catch (error) {
        console.error('[CustomerConversationDO] Error handling notify-message:', error);
        return new Response(JSON.stringify({ success: false, error: 'Internal server error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    // Notify about message update (called after media processing completes)
    if (url.pathname === '/notify-message-updated' && request.method === 'POST') {
      try {
        this.refreshHibernatedConnections();

        const { conversationId, messageId, data } = await request.json() as {
          conversationId: string;
          messageId: string;
          data: CustomerMessageUpdateNotification;
        };

        console.log(`[CustomerConversationDO] Received notify-message-updated:`, {
          conversationId,
          messageId,
          attachmentCount: data?.file_attachments?.length || 0,
          totalConnections: this.connections.size
        });

        await this.notifyMessageUpdated(conversationId, messageId, data);

        return new Response(JSON.stringify({ success: true }), {
          headers: { 'Content-Type': 'application/json' }
        });
      } catch (error) {
        console.error('[CustomerConversationDO] Error handling notify-message-updated:', error);
        return new Response(JSON.stringify({ success: false, error: 'Internal server error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    return new Response('Not Found', { status: 404 });
  }

  /**
   * Handle WebSocket connection establishment
   * Adapted from Chat Project's AuthorizationDurableObject.clientConnected()
   */
  async clientConnected(sessionId: string, conversationId: string): Promise<Response> {
    const webSocketPair = new WebSocketPair();
    const [client, server] = Object.values(webSocketPair);

    if (!sessionId) {
      server.close(1008, 'Session ID is required');
      return new Response('Session ID is required', { status: 400 });
    }

    // Validate session against KV store
    const validation = await this.validateSession(sessionId);
    if (!validation.valid || !validation.session) {
      const errorMessage = validation.error || 'Invalid session';
      server.close(1008, errorMessage);
      return new Response(JSON.stringify({ success: false, error: errorMessage }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const userId = validation.session.userId;
    const displayName = validation.session.displayName;
    const role = validation.session.role || 'agent';

    // FIX: Generate unique connectionId to support multiple connections per user
    const connectionId = this.generateConnectionId();

    console.log(`[CustomerConversationDO] Client connecting:`, {
      connectionId,
      conversationId,
      userId,
      role
    });

    const connectedAt = nowMs();
    const attachment = this.createConnectionAttachment(
      connectionId,
      userId,
      displayName,
      role,
      conversationId,
      connectedAt,
      Math.floor(validation.session.expiresAt / 1000)
    );

    this.addHibernatableConnection(server, attachment);
    await this.scheduleAlarm();

    console.log(`[CustomerConversationDO] Client connected. Total connections: ${this.connections.size}, Unique users: ${this.getUniqueUserCount()}`);

    // Notify other clients about the new connection (agent presence)
    await this.broadcastUserPresence(userId, true, connectionId);

    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Handle WebSocket connection with pre-validated user info
   * Called when index.ts has already validated the JWT token
   * This skips redundant KV session validation for better performance
   */
  async clientConnectedValidated(
    userId: string,
    role: string,
    displayName: string,
    conversationId: string,
    tokenExp?: number,
    token?: SocketToken
  ): Promise<Response> {
    const webSocketPair = new WebSocketPair();
    const [client, server] = Object.values(webSocketPair);

    // FIX: Generate unique connectionId to support multiple connections per user
    const connectionId = this.generateConnectionId();

    console.log(`[CustomerConversationDO] Client connecting (pre-validated):`, {
      connectionId,
      conversationId,
      userId,
      role,
      displayName
    });

    const connectedAt = nowMs();
    const attachment = this.createConnectionAttachment(
      connectionId,
      userId,
      displayName,
      role,
      conversationId,
      connectedAt,
      tokenExp,
      token
    );

    this.addHibernatableConnection(server, attachment);
    await this.scheduleAlarm();

    console.log(`[CustomerConversationDO] Client connected (pre-validated). Total connections: ${this.connections.size}, Unique users: ${this.getUniqueUserCount()}`);

    // Notify other clients about the new connection (agent presence)
    await this.broadcastUserPresence(userId, true, connectionId);

    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Handle incoming WebSocket messages
   * Currently not used - messages sent via HTTP API then broadcasted
   */
  // P2-6: Added override modifier for strict mode compliance
  override async webSocketMessage(_ws: WebSocket, message: unknown) {
    console.log('[CustomerConversationDO] Received WebSocket message:', message);
    // Future: Handle client-side events (typing indicators, read receipts, etc.)
  }

  override async webSocketClose(ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): Promise<void> {
    await this.removeConnectionForSocket(ws, 'closed');
    await this.scheduleAlarm();
  }

  override async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error('[CustomerConversationDO] WebSocket error:', error);
    await this.removeConnectionForSocket(ws, 'errored');
  }

  override async alarm(): Promise<void> {
    await this.ready;
    this.refreshHibernatedConnections();
    const nowSec = Math.floor(Date.now() / 1000);
    const expired = Array.from(this.connections.values())
      .filter(conn => typeof conn.tokenExp === 'number' && conn.tokenExp <= nowSec);
    await this.closeConnections(expired, 4401, 'Token expired');

    if (this.accessCheckDeadline && this.accessCheckDeadline <= Date.now()) {
      // Cleared first: revalidation sets a short retry deadline when D1 is unavailable.
      this.accessCheckDeadline = null;
      await this.revalidateAccess();
    }
    await this.scheduleAlarm();
  }

  /** Close sockets, drop them, and announce presence loss for users with no remaining socket. */
  private async closeConnections(conns: ConnectionInfo[], code: number, reason: string): Promise<void> {
    for (const conn of conns) {
      try { conn.socket.serializeAttachment(null); } catch { /* socket already gone */ }
      try { conn.socket.close(code, reason); } catch { /* socket already gone */ }
      for (const [id, c] of this.connections) if (c === conn) this.connections.delete(id);
    }
    for (const userId of new Set(conns.map(c => c.userId))) {
      if (!this.isUserConnected(userId)) await this.broadcastUserPresence(userId, false);
    }
  }

  /**
   * Re-check live D1 access for agent/admin sockets. Only a definite denial
   * closes a socket; when D1 cannot answer the socket stays and the check is
   * retried in 30s. Returns true when deferred.
   */
  private async revalidateAccess(userIds?: string[]): Promise<boolean> {
    this.refreshHibernatedConnections();
    const auth = new WebSocketAuthService(this.env);
    const decisions = new Map<string, boolean>();
    const revoked: ConnectionInfo[] = [];
    let deferred = false;
    for (const conn of this.connections.values()) {
      // Customer-role sockets have no agent record; they are bounded by token expiry only.
      if (conn.role !== 'agent' && conn.role !== 'admin') continue;
      if (userIds && !userIds.includes(conn.userId)) continue;
      const key = `${conn.userId}:${conn.conversationId}`;
      if (!decisions.has(key)) {
        try {
          decisions.set(key, await auth.hasLiveConversationAccess(conn.userId, conn.conversationId));
        } catch (error) {
          console.error('[CustomerConversationDO] Access check unavailable, retrying later:', error);
          decisions.set(key, true);
          deferred = true;
        }
      }
      if (!decisions.get(key)) { revoked.push(conn); continue; }
      // Logout revokes the jti; a password change moves the token epoch. Both end the socket here.
      if (conn.token) {
        try {
          if (await this.isSocketTokenRevoked(conn.userId, conn.token)) revoked.push(conn);
        } catch (error) {
          console.error('[CustomerConversationDO] Revocation check unavailable, retrying later:', error);
          deferred = true;
        }
      }
    }
    if (deferred) {
      // Retry chain stops by count: backoff 30s, 60s, 120s, 240s, then after
      // MAX_ACCESS_CHECK_RETRIES failures stay on the normal 5-minute cadence
      // (counter held at the cap) until a check succeeds and clears it. The counter is
      // persisted so eviction cannot restart it.
      const failures = ((await this.ctx.storage.get<number>('accessCheckFailures')) ?? 0) + 1;
      const delay = failures >= MAX_ACCESS_CHECK_RETRIES ? 300000 : 30000 * 2 ** (failures - 1);
      this.accessCheckDeadline = Date.now() + delay;
      await this.ctx.storage.put('accessCheckDeadline', this.accessCheckDeadline);
      await this.ctx.storage.put('accessCheckFailures', Math.min(failures, MAX_ACCESS_CHECK_RETRIES));
    } else {
      await this.ctx.storage.delete('accessCheckFailures');
    }
    await this.closeConnections(revoked, 4403, 'Access revoked');
    return deferred;
  }

  private async isSocketTokenRevoked(userId: string, token: SocketToken): Promise<boolean> {
    if (await this.env.CACHE.get(`revoked:${token.jti}`)) return true;
    return isIssuedBeforeTokenEpoch(this.env.CACHE, { userId, iat: token.iat, iatMs: token.iatMs });
  }

  /** Earliest of token expiry / access re-check. Stops when no socket remains. */
  private async scheduleAlarm(): Promise<void> {
    let nextExp: number | undefined;
    for (const conn of this.connections.values()) {
      if (typeof conn.tokenExp === 'number' && (nextExp === undefined || conn.tokenExp < nextExp)) {
        nextExp = conn.tokenExp;
      }
    }
    if (this.connections.size > 0 && !this.accessCheckDeadline) {
      this.accessCheckDeadline = Date.now() + 300000;
      await this.ctx.storage.put('accessCheckDeadline', this.accessCheckDeadline);
    } else if (this.connections.size === 0 && this.accessCheckDeadline) {
      this.accessCheckDeadline = null;
      await this.ctx.storage.delete('accessCheckDeadline');
    }
    if (nextExp === undefined && !this.accessCheckDeadline) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    // Re-arms only while sockets are open: stops once the last socket closes (no deadline left).
    await this.ctx.storage.setAlarm(Math.max(Date.now(), Math.min(
      nextExp === undefined ? Infinity : nextExp * 1000,
      this.accessCheckDeadline ?? Infinity
    )));
  }

  private async handleEvict(request: Request): Promise<Response> {
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return new Response('Invalid eviction request', { status: 400 });
    }
    const { userId, userIds } = body as { userId?: unknown; userIds?: unknown };
    const ids = userIds ?? (userId === undefined ? undefined : [userId]);
    if (ids !== undefined && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && id.length > 0))) {
      return new Response('Invalid userIds', { status: 400 });
    }
    const deferred = await this.revalidateAccess(ids as string[] | undefined);
    await this.scheduleAlarm();
    return Response.json({ success: !deferred }, { status: deferred ? 503 : 200 });
  }

  private async removeConnectionForSocket(ws: WebSocket, eventName: string): Promise<void> {
    const attachment = ws.deserializeAttachment();
    if (!this.isConnectionAttachment(attachment)) {
      return;
    }

    console.log(`[CustomerConversationDO] Connection ${eventName}: ${attachment.connectionId} (user: ${attachment.userId})`);
    this.connections.delete(attachment.connectionId);

    if (!this.isUserConnected(attachment.userId)) {
      await this.broadcastUserPresence(attachment.userId, false, attachment.connectionId);
    }

    console.log(`[CustomerConversationDO] Remaining connections: ${this.connections.size}`);
  }

  /**
   * Check if a user has any active connections
   */
  private isUserConnected(userId: string): boolean {
    for (const conn of this.connections.values()) {
      if (conn.userId === userId) {
        return true;
      }
    }
    return false;
  }

  /**
   * Get count of unique connected users
   */
  private getUniqueUserCount(): number {
    const userIds = new Set<string>();
    for (const conn of this.connections.values()) {
      userIds.add(conn.userId);
    }
    return userIds.size;
  }

  /**
   * Broadcast user presence changes to all connected clients
   * Adapted from Chat Project's AuthorizationDO.broadcastUserPresence()
   *
   * FIX: Now broadcasts to ALL connections, not just other users
   * This ensures all tabs/windows of the same user receive updates
   */
  private async broadcastUserPresence(userId: string, isOnline: boolean, excludeConnectionId?: string) {
    const notification = JSON.stringify({
      type: isOnline ? 'USER_CONNECTED' : 'USER_DISCONNECTED',
      userId,
      timestamp: nowMs()
    });

    console.log(`[CustomerConversationDO] Broadcasting presence:`, {
      userId,
      isOnline,
      totalConnections: this.connections.size,
      uniqueUsers: this.getUniqueUserCount()
    });

    // FIX: Broadcast to ALL connections except the one that triggered the event
    for (const [connId, conn] of this.connections.entries()) {
      // Skip the connection that triggered this event
      if (connId === excludeConnectionId) {
        continue;
      }

      if (conn.socket.readyState === WebSocket.OPEN) {
        try {
          conn.socket.send(notification);
          console.log(`  [CustomerConversationDO] Sent presence to connection: ${connId} (user: ${conn.userId})`);
        } catch (error) {
          console.error(`[CustomerConversationDO] Failed to send presence to ${connId}:`, error);
          this.connections.delete(connId);
        }
      }
    }
  }

  /**
   * Broadcast a new message to all connected clients
   * Called by CustomerMessageDO after message creation
   * Adapted from Chat Project's AuthorizationDO.notifyChannelUpdate()
   *
   * FIX: Now broadcasts to ALL connections, including multiple tabs from same user
   */
  public async notifyNewMessage(conversationId: string, message: CustomerMessageNotification): Promise<void> {
    this.refreshHibernatedConnections();

    // FIX: Use lowercase 'new_message' to match frontend WebSocketEventRouter
    // The frontend expects lowercase event types for routing to channels
    const notification = JSON.stringify({
      type: 'new_message',
      conversationId,
      // FIX: Include message data at top level for frontend compatibility
      data: {
        conversationId,
        content: message.content,
        messageType: message.messageType,
        senderType: message.senderType,
        senderId: message.senderId,
        platform: message.platform || 'line',
        timestamp: nowMs()
      },
      message, // Keep original message for backward compatibility
      timestamp: nowMs()
    });

    // Get unique user IDs for logging
    const uniqueUserIds = new Set<string>();
    for (const conn of this.connections.values()) {
      uniqueUserIds.add(conn.userId);
    }

    console.log(`[CustomerConversationDO] Broadcasting new message:`, {
      conversationId,
      messageId: message.id,
      totalConnections: this.connections.size,
      uniqueUsers: uniqueUserIds.size,
      connectedUserIds: Array.from(uniqueUserIds)
    });

    let successCount = 0;
    let failureCount = 0;

    // FIX: Broadcast to ALL connections (including multiple tabs from same user)
    for (const [connId, conn] of this.connections.entries()) {
      console.log(`[CustomerConversationDO] Checking connection ${connId} (user: ${conn.userId}):`, {
        socketState: conn.socket.readyState,
        isOpen: conn.socket.readyState === WebSocket.OPEN
      });

      if (conn.socket.readyState === WebSocket.OPEN) {
        try {
          conn.socket.send(notification);
          successCount++;
          console.log(`[CustomerConversationDO] Message sent to connection ${connId} (user: ${conn.userId})`);
        } catch (error) {
          failureCount++;
          console.error(`[CustomerConversationDO] Failed to send message to ${connId}:`, error);
          // Remove stale connection
          this.connections.delete(connId);
        }
      } else {
        failureCount++;
        console.warn(`  [CustomerConversationDO] Removing stale connection: ${connId}`);
        this.connections.delete(connId);
      }
    }

    console.log(`[CustomerConversationDO] Broadcast complete:`, {
      successCount,
      failureCount,
      remainingConnections: this.connections.size
    });
  }

  /**
   * Broadcast a message_updated event to all connected clients
   * Called after deferred media processing completes (e.g., R2 upload done, file_attachments ready)
   */
  public async notifyMessageUpdated(
    conversationId: string,
    messageId: string,
    data: CustomerMessageUpdateNotification
  ): Promise<void> {
    this.refreshHibernatedConnections();

    const notification = JSON.stringify({
      type: 'message_updated',
      conversationId,
      data: {
        conversationId,
        messageId,
        ...data
      },
      timestamp: nowMs()
    });

    let successCount = 0;
    for (const [connId, conn] of this.connections.entries()) {
      if (conn.socket.readyState === WebSocket.OPEN) {
        try {
          conn.socket.send(notification);
          successCount++;
        } catch (error) {
          console.error(`[CustomerConversationDO] Failed to send update to ${connId}:`, error);
          this.connections.delete(connId);
        }
      } else {
        this.connections.delete(connId);
      }
    }

    console.log(`[CustomerConversationDO] message_updated broadcast:`, {
      messageId,
      successCount,
      remainingConnections: this.connections.size
    });
  }

  /**
   * Get current connection count
   * Useful for monitoring and debugging
   */
  public getConnectionCount(): number {
    this.refreshHibernatedConnections();
    return this.connections.size;
  }

  /**
   * Get list of connected user IDs (unique)
   * Useful for debugging
   */
  public getConnectedUsers(): string[] {
    this.refreshHibernatedConnections();

    const userIds = new Set<string>();
    for (const conn of this.connections.values()) {
      userIds.add(conn.userId);
    }
    return Array.from(userIds);
  }

  /**
   * Get detailed connection info for debugging
   */
  public getConnectionDetails(): Array<{ connectionId: string; userId: string; connectedAt: number }> {
    this.refreshHibernatedConnections();

    const details: Array<{ connectionId: string; userId: string; connectedAt: number }> = [];
    for (const [connId, conn] of this.connections.entries()) {
      details.push({
        connectionId: connId,
        userId: conn.userId,
        connectedAt: conn.connectedAt
      });
    }
    return details;
  }
}
