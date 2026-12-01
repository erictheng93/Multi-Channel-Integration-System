// Broadcaster Delivery Service
// Event queuing, processing, target delivery, and batch operations

import type { DurableObjectEvent, BroadcastTarget } from '../../types/websocket-types';
import type { BroadcasterContext } from './broadcaster-helpers';
import type { BroadcasterHelpers } from './broadcaster-helpers';
import { createContextLogger } from '../../utils/logger';
import { nowISO, nowMs } from '@/utils/timestamp'

const log = createContextLogger('MessageBroadcaster');

type QueuedEvent = DurableObjectEvent & {
  targets: BroadcastTarget[];
  options: unknown;
  queuedAt: number;
  retryCount: number;
  retryAt?: number;
  retryTarget?: string;
};

interface BroadcasterEnv {
  CONVERSATION_ROOM: DurableObjectNamespace;
  USER_CONNECTION: DurableObjectNamespace;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Handles all event delivery for MessageBroadcaster:
 * - Queue management with priority-aware overflow eviction
 * - Batch processing of normal and high-priority queues
 * - Target-specific delivery (conversation, user, team, global)
 * - Parallel batch delivery optimization
 */
export class BroadcasterDeliveryService {
  constructor(
    private ctx: BroadcasterContext,
    private helpers: BroadcasterHelpers
  ) {}

  private get eventQueue(): QueuedEvent[] {
    return this.ctx.eventQueue as QueuedEvent[];
  }

  private get highPriorityQueue(): QueuedEvent[] {
    return this.ctx.highPriorityQueue as QueuedEvent[];
  }

  private get env(): BroadcasterEnv {
    return this.ctx.env as BroadcasterEnv;
  }

  private createTargetedQueuedEvent(event: DurableObjectEvent, targets: BroadcastTarget[]): QueuedEvent {
    return {
      ...event,
      targets,
      options: event.deliveryOptions ?? {},
      queuedAt: nowMs(),
      retryCount: 0
    };
  }

  // =================== Queue Management ===================

  async queueEvent(event: DurableObjectEvent, targets: BroadcastTarget[], options: unknown = {}): Promise<void> {
    const enrichedEvent = {
      ...event,
      targets,
      options,
      queuedAt: nowMs(),
      retryAt: 0,
      retryCount: 0
    };

    // Route to appropriate queue based on priority
    if (event.priority === 'urgent' || event.priority === 'high') {
      this.highPriorityQueue.push(enrichedEvent);
    } else {
      this.eventQueue.push(enrichedEvent);
    }

    // Prevent queue overflow with priority-aware eviction
    if (this.eventQueue.length > this.ctx.config.MAX_QUEUE_SIZE) {
      const evictionCount = Math.min(
        this.ctx.config.BATCH_SIZE,
        this.eventQueue.length - this.ctx.config.MAX_QUEUE_SIZE + this.ctx.config.BATCH_SIZE
      );

      const lowPriorityIndices: number[] = [];
      for (let i = 0; i < this.eventQueue.length && lowPriorityIndices.length < evictionCount; i++) {
        const ev = this.eventQueue[i];
        if (!ev.priority || ev.priority === 'low' || ev.priority === 'normal') {
          lowPriorityIndices.push(i);
        }
      }

      let removedCount = 0;
      if (lowPriorityIndices.length >= evictionCount) {
        for (let i = lowPriorityIndices.length - 1; i >= 0 && removedCount < evictionCount; i--) {
          this.eventQueue.splice(lowPriorityIndices[i], 1);
          removedCount++;
        }
      } else {
        const removedEvents = this.eventQueue.splice(0, evictionCount);
        removedCount = removedEvents.length;
      }

      log.warn('Queue overflow, evicted events (priority-aware)', { removedCount });
      this.ctx.stats.evictedEvents = (this.ctx.stats.evictedEvents || 0) + removedCount;
    }

    if (this.highPriorityQueue.length > this.ctx.config.MAX_QUEUE_SIZE / 2) {
      log.error('High priority queue overflow', { size: this.highPriorityQueue.length });
    }

    // Update metrics
    this.ctx.stats.totalEvents++;
    this.ctx.stats.queueDepth = this.eventQueue.length + this.highPriorityQueue.length;

    await this.helpers.persistQueueState();
    await this.scheduleProcessing();
    console.log(`[MessageBroadcaster] Event queued: ${event.id} (Priority: ${event.priority})`);
  }

  /** Arms the drain alarm only while a queue holds events; never re-arms on an empty queue. */
  async scheduleProcessing(): Promise<void> {
    if (this.highPriorityQueue.length === 0 && this.eventQueue.length === 0) return;
    const now = Date.now();
    let due = now;
    if (this.highPriorityQueue.length === 0) {
      const batchTime = now + this.ctx.config.PROCESSING_INTERVAL;
      due = Infinity;
      for (const event of this.eventQueue) {
        due = Math.min(due, Math.max(batchTime, event.retryAt ?? 0));
        if (due === batchTime) break;
      }
    }
    const current = await this.ctx.state.storage.getAlarm();
    if (current === null || current > due) {
      // Stops when both queues drain. Each failed target gets at most three retries.
      await this.ctx.state.storage.setAlarm(due);
    }
  }

  /**
   * Alarm body. Terminates: each run removes events from the queues, failed
   * events are re-queued at most 3 times (retryFailedEvents), and the alarm is
   * re-armed only while events remain.
   */
  async drainQueues(): Promise<void> {
    try {
      while (this.highPriorityQueue.length > 0) {
        await this.processHighPriorityQueue();
      }
      await this.processEventQueue();
    } finally {
      this.ctx.stats.queueDepth = this.eventQueue.length + this.highPriorityQueue.length;
      await this.helpers.persistQueueState();
      await this.scheduleProcessing();
    }
  }

  // =================== Queue Processing ===================

  async processHighPriorityQueue(): Promise<void> {
    if (this.highPriorityQueue.length === 0) return;

    // splice is synchronous, so a single-threaded DO never hands one event to two batches.
    const batch = this.highPriorityQueue.splice(0, this.ctx.config.HIGH_PRIORITY_BATCH_SIZE);
    await this.processBatch(batch, 'high_priority');
  }

  async processEventQueue(): Promise<void> {
    if (this.eventQueue.length === 0) return;

    const now = Date.now();
    const batch: QueuedEvent[] = [];
    // Keep deferred events in order and remove the ready batch with one splice.
    let kept = 0;
    let scanned = 0;
    while (scanned < this.eventQueue.length && batch.length < this.ctx.config.BATCH_SIZE) {
      const event = this.eventQueue[scanned++]!;
      if ((event.retryAt ?? 0) <= now) batch.push(event);
      else this.eventQueue[kept++] = event;
    }
    if (batch.length) {
      this.eventQueue.splice(kept, batch.length);
      await this.processBatch(batch, 'normal');
    }
  }

  private async processBatch(events: QueuedEvent[], batchType: string): Promise<void> {
    const startTime = nowMs();
    let successCount = 0;
    let failureCount = 0;

    console.log(`[MessageBroadcaster] Processing ${batchType} batch: ${events.length} events`);

    const targetGroups = this.groupEventsByTarget(events);

    const processingPromises = Array.from(targetGroups.entries()).map(async ([target, targetEvents]) => {
      try {
        const deliveryCount = await this.deliverToTarget(target, targetEvents);
        successCount += deliveryCount;
      } catch (error) {
        log.error('Failed to deliver to target', { target, error: error instanceof Error ? error.message : String(error) });
        failureCount += targetEvents.length;
        this.retryFailedEvents(target, targetEvents);
      }
    });

    await Promise.allSettled(processingPromises);

    const processingTime = Date.now() - startTime;
    this.ctx.stats.successfulDeliveries += successCount;
    this.ctx.stats.failedDeliveries += failureCount;
    this.ctx.stats.lastProcessed = nowMs();
    this.ctx.stats.averageLatency =
      (this.ctx.stats.averageLatency + processingTime) / 2;

    console.log(`[MessageBroadcaster] Batch processed: ${successCount} success, ${failureCount} failed, ${processingTime}ms`);
  }

  // =================== Event Grouping ===================

  groupEventsByTarget(events: QueuedEvent[]): Map<string, QueuedEvent[]> {
    const groups = new Map<string, QueuedEvent[]>();
    const add = (key: string, event: QueuedEvent) => {
      const group = groups.get(key);
      if (group) group.push(event);
      else groups.set(key, [event]);
    };

    for (const event of events) {
      if (event.retryCount > 0 && event.retryTarget) {
        add(event.retryTarget, event);
        continue;
      }
      for (const target of event.targets) {
        if (target.type === 'global') {
          add('global:broadcast', event);
        } else if (target.type === 'conversation' || target.type === 'user' || target.type === 'team') {
          for (const id of target.targets) add(`${target.type}:${id}`, event);
        }
      }
    }

    return groups;
  }

  // =================== Target-Specific Delivery ===================

  async deliverToTarget(target: string, events: QueuedEvent[]): Promise<number> {
    const separator = target.indexOf(':');
    const targetType = target.slice(0, separator);
    const targetId = target.slice(separator + 1);

    if (!targetId && targetType !== 'global') {
      log.warn('Invalid target format', { target });
      return 0;
    }

    switch (targetType) {
      case 'conversation':
        return this.deliverToConversation(targetId!, events);
      case 'user':
        return this.deliverToUser(targetId!, events);
      case 'team':
        return this.deliverToTeam(targetId!, events);
      case 'global':
        return this.deliverGlobalBroadcast(events);
      default:
        log.warn('Unknown target type', { targetType });
        return 0;
    }
  }

  async deliverToConversation(conversationId: string, events: QueuedEvent[]): Promise<number> {
    try {
      let roomStub = this.ctx.conversationRooms.get(conversationId);

      if (!roomStub) {
        const id = this.env.CONVERSATION_ROOM.idFromName(conversationId);
        roomStub = this.env.CONVERSATION_ROOM.get(id);
        if (roomStub) {
          this.ctx.conversationRooms.set(conversationId, roomStub);
        }
      }

      if (!roomStub) {
        throw new Error(`Failed to get conversation room stub for ${conversationId}`);
      }

      const response = await roomStub.fetch(new Request('https://conversation-room/batch-events', {
        method: 'POST',
        body: JSON.stringify({ events }),
        headers: { 'Content-Type': 'application/json' }
      }));

      if (response.ok) {
        const result = await response.json() as { deliveredCount?: number };
        return result.deliveredCount || events.length;
      } else {
        throw new Error(`HTTP ${response.status}`);
      }
    } catch (error) {
      log.error('Conversation delivery error', { conversationId, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  async deliverToUser(userId: string, events: QueuedEvent[]): Promise<number> {
    return (await this.deliverToUserWithPresence(userId, events)).delivered;
  }

  /**
   * Deliver to one user and report how many live sockets the UserConnection had.
   * `connections` is undefined when the callee did not report it (older deploy).
   *
   * The registry (ctx.userConnections) holds ONLINE users only and is maintained by
   * /register-connection and /unregister-connection, so a stub created here for an
   * unregistered user (e.g. a D1 team member) is deliberately NOT cached in it.
   */
  private async deliverToUserWithPresence(
    userId: string,
    events: QueuedEvent[]
  ): Promise<{ delivered: number; connections?: number }> {
    try {
      let userStub = this.ctx.userConnections.get(userId);

      if (!userStub) {
        const id = this.env.USER_CONNECTION.idFromName(userId);
        userStub = this.env.USER_CONNECTION.get(id);
      }

      if (!userStub) {
        throw new Error(`Failed to get user connection stub for ${userId}`);
      }

      const response = await userStub.fetch(new Request('https://user-connection/batch-events', {
        method: 'POST',
        body: JSON.stringify({ events }),
        headers: { 'Content-Type': 'application/json' }
      }));

      if (response.ok) {
        const result = await response.json() as { deliveredCount?: number; connections?: number };
        // registerWithMessageBroadcaster is one-shot: if it failed, a confirmed live socket
        // found here is the only chance to put the user back in the global-broadcast registry.
        if (typeof result.connections === 'number' && result.connections > 0 && !this.ctx.userConnections.has(userId)) {
          this.ctx.userConnections.set(userId, userStub);
          // Every insertion bumps the generation, or an in-flight global probe would prune this entry.
          this.ctx.userRegistrationGen.set(userId, (this.ctx.userRegistrationGen.get(userId) ?? 0) + 1);
          this.ctx.stats.activeConnections++;
          await this.helpers.persistConnectionIds();
        }
        return {
          delivered: result.deliveredCount || events.length,
          connections: typeof result.connections === 'number' ? result.connections : undefined
        };
      } else {
        throw new Error(`HTTP ${response.status}`);
      }
    } catch (error) {
      log.error('User delivery error', { userId, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  async deliverToTeam(teamId: string, events: QueuedEvent[]): Promise<number> {
    try {
      const teamMembers = await this.helpers.getTeamMembers(teamId);
      let totalDelivered = 0;

      // Detailed logging for team broadcast debugging
      const firstEvent = events[0];
      const firstEventData = isRecord(firstEvent?.data) ? firstEvent.data : {};
      const eventAction = firstEventData.action;
      const eventId = firstEvent?.id;
      const conversationId = firstEvent?.conversationId;
      console.log('[MessageBroadcaster] ===== TEAM DELIVERY START =====');
      console.log('[MessageBroadcaster] Delivering to team', {
        teamId,
        memberCount: teamMembers.length,
        memberIds: teamMembers,
        eventId,
        eventAction,
        eventType: firstEvent?.type,
        conversationId,
        timestamp: nowISO()
      });

      const deliveryPromises = teamMembers.map(async (userId: string) => {
        try {
          const delivered = await this.deliverToUser(userId, events);
          console.log('[MessageBroadcaster] Delivered to user', {
            userId,
            teamId,
            eventAction,
            delivered
          });
          return delivered;
        } catch (error) {
          log.error('Team member delivery error', { userId, error: error instanceof Error ? error.message : String(error) });
          return 0;
        }
      });

      const results = await Promise.allSettled(deliveryPromises);
      results.forEach(result => {
        if (result.status === 'fulfilled') {
          totalDelivered += result.value;
        }
      });

      return totalDelivered;
    } catch (error) {
      log.error('Team delivery error', { teamId, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  async deliverGlobalBroadcast(events: QueuedEvent[]): Promise<number> {
    try {
      let totalDelivered = 0;

      // Resolve visibility once per conversation, using current assignment and
      // membership rather than the producer's target or a socket's old team.
      const recipients = new Map<string, Set<string> | null>();
      const contexts = new Map<QueuedEvent, string | null>();
      for (const event of events) {
        const dataId = isRecord(event.data) ? event.data.conversationId : undefined;
        const conversationId = event.conversationId ?? dataId;
        const requiresConversation = /^(new_message$|batch_message$|message_|delayed_message_|conversation_|typing_|participant_)/.test(event.type);
        if ((event.conversationId && dataId && event.conversationId !== dataId) ||
            (conversationId !== undefined && (typeof conversationId !== 'string' || !conversationId)) ||
            (requiresConversation && !conversationId)) continue;
        contexts.set(event, typeof conversationId === 'string' ? conversationId : null);
        if (typeof conversationId === 'string' && !recipients.has(conversationId)) {
          recipients.set(conversationId, await this.helpers.getConversationRecipients(conversationId));
        }
      }

      // DEBUG: Log registered connections before broadcast
      const registeredUsers = Array.from(this.ctx.userConnections.keys());
      const registeredConversations = Array.from(this.ctx.conversationRooms.keys());
      console.log(`[MessageBroadcaster] deliverGlobalBroadcast called:`, {
        eventCount: events.length,
        eventTypes: events.map(e => e.type),
        registeredUserCount: registeredUsers.length,
        registeredUsers: registeredUsers.slice(0, 10),
        registeredConversationCount: registeredConversations.length
      });

      // Broadcast to all active conversation rooms
      const conversationPromises = Array.from(this.ctx.conversationRooms.entries()).map(async ([conversationId, _stub]) => {
        try {
          const visible = events.filter(event => contexts.has(event) &&
            (contexts.get(event) === null || (contexts.get(event) === conversationId && recipients.get(conversationId) !== null)));
          return visible.length ? await this.deliverToConversation(conversationId, visible) : 0;
        } catch (error) {
          log.error('Global conversation delivery error', { conversationId, error: error instanceof Error ? error.message : String(error) });
          return 0;
        }
      });

      // Broadcast to all active user connections; users that report zero live
      // sockets are stale registry entries and are pruned after the fan-out.
      // The registration generation is captured before the probe so a registration that lands
      // during the fan-out is not pruned on the strength of this earlier probe.
      const stale: Array<[string, number]> = [];
      const userPromises = Array.from(this.ctx.userConnections.keys()).map(async (userId) => {
        const gen = this.ctx.userRegistrationGen.get(userId) ?? 0;
        try {
          console.log(`[MessageBroadcaster] Delivering to user: ${userId}`);
          const visible = events.filter(event => contexts.has(event) &&
            (contexts.get(event) === null || recipients.get(contexts.get(event)!)?.has(String(userId))));
          // No request for users who cannot see these events (DO requests are billed); their
          // stale entry, if any, is pruned the next time they are a recipient.
          if (!visible.length) return 0;
          const { delivered, connections } = await this.deliverToUserWithPresence(userId, visible);
          // Missing `connections` means unknown (older UserConnection): keep the entry.
          if (connections === 0) stale.push([userId, gen]);
          console.log(`[MessageBroadcaster] Delivered to user ${userId}: ${delivered} events`);
          return delivered;
        } catch (error) {
          log.error('Global user delivery error', { userId, error: error instanceof Error ? error.message : String(error) });
          return 0;
        }
      });

      const allResults = await Promise.allSettled([...conversationPromises, ...userPromises]);
      allResults.forEach(result => {
        if (result.status === 'fulfilled') {
          totalDelivered += result.value;
        }
      });

      let pruned = 0;
      for (const [userId, gen] of stale) {
        // Generation check: /register-connection bumps it, so a user who came online
        // after the probe keeps their entry.
        if (this.ctx.userConnections.has(userId) && (this.ctx.userRegistrationGen.get(userId) ?? 0) === gen) {
          this.ctx.userConnections.delete(userId);
          pruned++;
        }
      }
      if (pruned > 0) {
        this.ctx.stats.activeConnections = Math.max(0, this.ctx.stats.activeConnections - pruned);
        await this.helpers.persistConnectionIds();
      }

      console.log(`[MessageBroadcaster] Global broadcast complete: ${totalDelivered} total deliveries`);
      return totalDelivered;
    } catch (error) {
      log.error('Global broadcast error', { error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  // =================== Retry Logic ===================

  private retryFailedEvents(target: string, events: QueuedEvent[]): void {
    for (const event of events) {
      const retryCount = (event.retryCount || 0) + 1;
      if (retryCount <= 3 && event.priority !== 'low') {
        this.eventQueue.push({ ...event, retryCount, retryTarget: target, retryAt: Date.now() + retryCount * 1000 });
      }
    }
  }

  // =================== Batch Delivery Utilities ===================

  /**
   * Split array into chunks of specified size for parallel batch delivery
   */
  chunkArray<T>(array: T[], chunkSize: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += chunkSize) {
      chunks.push(array.slice(i, i + chunkSize));
    }
    return chunks;
  }

  /**
   * Parallel batch delivery to conversations
   * Performance: 100 targets × 50ms sequential → 10 batches × 50ms parallel = 90% reduction
   */
  async batchDeliverToConversations(
    event: DurableObjectEvent,
    conversationIds: string[]
  ): Promise<{ successful: number; failed: number }> {
    const startTime = nowMs();
    let successful = 0;
    let failed = 0;

    const batches = this.chunkArray(conversationIds, this.ctx.config.DELIVERY_BATCH_SIZE);
    console.log(`[MessageBroadcaster] Processing ${conversationIds.length} conversations in ${batches.length} batches`);

    for (const batch of batches) {
      const batchPromises = batch.map(async (conversationId) => {
        try {
          await this.deliverToConversation(conversationId, [
            this.createTargetedQueuedEvent(event, [{ type: 'conversation', targets: [conversationId] }])
          ]);
          return { success: true };
        } catch (error) {
          log.error('Failed to deliver to conversation', { conversationId, error: error instanceof Error ? error.message : String(error) });
          return { success: false };
        }
      });

      const results = await Promise.allSettled(batchPromises);
      results.forEach(result => {
        if (result.status === 'fulfilled' && result.value.success) {
          successful++;
        } else {
          failed++;
        }
      });
    }

    const processingTime = Date.now() - startTime;
    console.log(`[MessageBroadcaster] Batch delivery complete: ${successful} success, ${failed} failed in ${processingTime}ms`);
    return { successful, failed };
  }

  /**
   * Parallel batch delivery to users
   */
  async batchDeliverToUsers(
    event: DurableObjectEvent,
    userIds: string[]
  ): Promise<{ successful: number; failed: number }> {
    const startTime = nowMs();
    let successful = 0;
    let failed = 0;

    const batches = this.chunkArray(userIds, this.ctx.config.DELIVERY_BATCH_SIZE);
    console.log(`[MessageBroadcaster] Processing ${userIds.length} users in ${batches.length} batches`);

    for (const batch of batches) {
      const batchPromises = batch.map(async (userId) => {
        try {
          await this.deliverToUser(userId, [
            this.createTargetedQueuedEvent(event, [{ type: 'user', targets: [userId] }])
          ]);
          return { success: true };
        } catch (error) {
          log.error('Failed to deliver to user', { userId, error: error instanceof Error ? error.message : String(error) });
          return { success: false };
        }
      });

      const results = await Promise.allSettled(batchPromises);
      results.forEach(result => {
        if (result.status === 'fulfilled' && result.value.success) {
          successful++;
        } else {
          failed++;
        }
      });
    }

    const processingTime = Date.now() - startTime;
    console.log(`[MessageBroadcaster] Batch delivery complete: ${successful} success, ${failed} failed in ${processingTime}ms`);
    return { successful, failed };
  }

  /**
   * Parallel batch delivery to teams (two-level parallelization)
   */
  async batchDeliverToTeams(
    event: DurableObjectEvent,
    teamIds: number[]
  ): Promise<{ successful: number; failed: number }> {
    const startTime = nowMs();
    let successful = 0;
    let failed = 0;

    const batches = this.chunkArray(teamIds, this.ctx.config.DELIVERY_BATCH_SIZE);
    console.log(`[MessageBroadcaster] Processing ${teamIds.length} teams in ${batches.length} batches`);

    for (const batch of batches) {
      const batchPromises = batch.map(async (teamId) => {
        try {
          await this.deliverToTeam(String(teamId), [
            this.createTargetedQueuedEvent(event, [{ type: 'team', targets: [String(teamId)] }])
          ]);
          return { success: true };
        } catch (error) {
          log.error('Failed to deliver to team', { teamId, error: error instanceof Error ? error.message : String(error) });
          return { success: false };
        }
      });

      const results = await Promise.allSettled(batchPromises);
      results.forEach(result => {
        if (result.status === 'fulfilled' && result.value.success) {
          successful++;
        } else {
          failed++;
        }
      });
    }

    const processingTime = Date.now() - startTime;
    console.log(`[MessageBroadcaster] Batch delivery complete: ${successful} success, ${failed} failed in ${processingTime}ms`);
    return { successful, failed };
  }
}
