import { describe, expect, it } from 'vitest'

import { WebSocketAnalyticsService } from '@/monitoring/websocket-analytics-service'

describe('WebSocketAnalyticsService hourly array cap', () => {
  it('keeps the hourly errors[] bounded while errorCount keeps counting', async () => {
    const store = new Map<string, string>()
    const env = {
      CACHE: {
        get: async (k: string) => store.get(k) ?? null,
        put: async (k: string, v: string) => { store.set(k, v) }
      }
    }
    const svc = new WebSocketAnalyticsService(env as never)
    const total = WebSocketAnalyticsService.MAX_HOURLY_ERROR_ENTRIES + 50
    for (let i = 0; i < total; i++) {
      await (svc as any).updateHourlyStats({ timestamp: i, errorCode: 1006, errorType: 't', message: '' })
    }
    const key = [...store.keys()].find(k => k.includes('hourly'))!
    const stats = JSON.parse(store.get(key)!)
    expect(stats.errors.length).toBe(WebSocketAnalyticsService.MAX_HOURLY_ERROR_ENTRIES)
    expect(stats.errorCount).toBe(total)
    expect(stats.errors[stats.errors.length - 1].timestamp).toBe(total - 1)
  })
})
