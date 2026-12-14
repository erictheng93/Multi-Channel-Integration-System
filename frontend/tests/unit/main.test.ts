import { expect, it, vi } from 'vitest'
import type * as Vue from 'vue'

vi.mock('@/router', () => ({ default: {} }))
vi.mock('@/App.vue', () => ({ default: {} }))
vi.mock('vue', async importOriginal => ({
  ...await importOriginal<typeof Vue>(),
  createApp: () => ({ use: vi.fn(), mount: vi.fn() })
}))

it('reloads once for a stale chunk and lets repeated failures propagate for 10 seconds', async () => {
  vi.stubGlobal('requestIdleCallback', vi.fn())
  try {
    await import('@/main')
    const now = vi.spyOn(Date, 'now').mockReturnValue(20_000)
    const reload = vi.fn()
    const target = window
    vi.stubGlobal('window', { location: { reload } })
    const fail = () => target.dispatchEvent(new Event('vite:preloadError', { cancelable: true }))
    expect(fail()).toBe(false)
    expect(reload).toHaveBeenCalledOnce()
    expect(fail()).toBe(true)
    expect(reload).toHaveBeenCalledOnce()
    now.mockReturnValue(30_000)
    expect(fail()).toBe(false)
    expect(reload).toHaveBeenCalledTimes(2)
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    sessionStorage.removeItem('vite:preloadReloadAt')
  }
})
