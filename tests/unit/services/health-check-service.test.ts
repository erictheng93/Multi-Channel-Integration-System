import { afterEach, expect, it, vi } from 'vitest'
import { CacheHealthChecker } from '@/health-checkers/cache-checker'
import { HealthCheckService } from '@/services/health-check-service'

afterEach(() => {
  vi.useRealTimers()
  CacheHealthChecker.clearCache()
})

it('keeps overlapping KV probes independent and releases their timers', async () => {
  vi.useFakeTimers()
  const put = vi.fn(async (_key: string) => {})
  const checker = new CacheHealthChecker({
    put,
    get: async () => 'health_check_value',
    delete: async () => {}
  })
  const service = new HealthCheckService()
  service.registerChecker(checker)
  service.registerChecker(checker)
  try {
    await Promise.all([service.runAllChecks(), service.runAllChecks()])
    expect(new Set(put.mock.calls.map(([key]) => key)).size).toBe(2)
    expect(vi.getTimerCount()).toBe(1)
  } finally {
    service.destroy()
  }
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps each health report consistent when an older check finishes last', async () => {
  const service = new HealthCheckService()
  let finish!: () => void
  const get = vi.fn<() => Promise<string | null>>()
    .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(null) }))
    .mockResolvedValue('health_check_value')
  const checker = new CacheHealthChecker({ put: vi.fn(), get, delete: vi.fn() })
  service.registerChecker(checker)
  try {
    const older = service.runAllChecks()
    await service.runAllChecks()
    finish()
    expect((await older).infrastructure.cache.status).toBe('critical')
    expect((await service.getSystemHealth()).infrastructure.cache.status).toBe('healthy')
    expect((await checker.check()).status).toBe('healthy')
    expect(get).toHaveBeenCalledTimes(2)
  } finally {
    service.destroy()
  }
})
