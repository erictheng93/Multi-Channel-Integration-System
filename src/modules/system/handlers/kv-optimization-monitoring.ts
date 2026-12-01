/**
 * KV Optimization Monitoring Handler
 *
 * In-memory request-frequency counters fed by the auth middleware. The HTTP routes that
 * read them (/api/monitoring/kv/*) were removed; the high-frequency warning log remains.
 *
 * Created: 2025-01-08 (P0 Optimization)
 */

import { createContextLogger } from '@/utils/logger';
import { nowMs } from '@/utils/timestamp'

const logger = createContextLogger('KVOptimizationMonitoring');

/**
 * Global request counters for frequency tracking
 * Map<userId, { count: number; lastReset: number; hourlyStats: number[] }>
 */
const requestCounters = new Map<string, {
  count: number;
  lastReset: number;
  hourlyStats: number[];
  peakRequestsPerHour: number;
}>();

/**
 * KV operation counters (for comparison with old implementation)
 * This is for monitoring purposes only - actual implementation uses zero KV ops
 */
const kvOperationStats = {
  // Theoretical savings (based on old implementation)
  savedReads: 0,
  savedWrites: 0,
  startTime: nowMs(),
  // Actual operations (should be minimal after optimization)
  actualReads: 0,
  actualWrites: 0,
};

/**
 * Increment request counter for a user
 * Called from auth middleware
 */
function incrementRequestCounter(userId: string): void {
  const now = nowMs();
  const counter = requestCounters.get(userId) || {
    count: 0,
    lastReset: now,
    hourlyStats: [],
    peakRequestsPerHour: 0
  };

  // Reset counter every hour
  if (now - counter.lastReset > 60 * 60 * 1000) {
    // Store hourly stat before reset
    counter.hourlyStats.push(counter.count);
    if (counter.count > counter.peakRequestsPerHour) {
      counter.peakRequestsPerHour = counter.count;
    }

    // Keep only last 24 hours of stats
    if (counter.hourlyStats.length > 24) {
      counter.hourlyStats.shift();
    }

    // Detect abnormally high frequency
    if (counter.count > 100) {
      logger.warn('High request frequency detected', {
        userId,
        requestsLastHour: counter.count,
        averagePerDay: counter.hourlyStats.reduce((a, b) => a + b, 0) / counter.hourlyStats.length
      });
    }

    // Reset
    requestCounters.set(userId, {
      count: 1,
      lastReset: now,
      hourlyStats: counter.hourlyStats,
      peakRequestsPerHour: counter.peakRequestsPerHour
    });
  } else {
    counter.count++;
    requestCounters.set(userId, counter);
  }
}

/**
 * Track theoretical KV savings
 * In old implementation, each auth request would do 1 KV read
 * Every 15 minutes, it would also do 1 KV write
 */
function trackTheoreticalKVSavings(wasDebounced: boolean): void {
  kvOperationStats.savedReads++;
  if (!wasDebounced) {
    kvOperationStats.savedWrites++;
  }
}

export { incrementRequestCounter, trackTheoreticalKVSavings };
