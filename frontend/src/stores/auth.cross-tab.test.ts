/**
 * The session cookie is shared by every tab: a tab still showing user A must start over
 * once another tab signs in as B, and must be left alone when A signs in again.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

vi.mock('@/api/auth', () => ({
  authApi: {
    login: async () => ({ success: true, data: { agent: { id: 'b' } } }),
    logout: async () => ({}),
    removeAuthHeader: vi.fn()
  }
}))
vi.mock('@/api/base', () => ({ apiClient: { setContextTeam: vi.fn(), removeAuthHeader: vi.fn() } }))

class FakeChannel {
  static instances: FakeChannel[] = []
  onmessage: ((_event: { data: unknown }) => void) | null = null
  postMessage = vi.fn()
  constructor() { FakeChannel.instances.push(this) }
}

describe('auth across tabs', () => {
  afterEach(() => vi.unstubAllGlobals())

  async function freshStore() {
    vi.stubGlobal('BroadcastChannel', FakeChannel)
    setActivePinia(createPinia())
    const { useAuthStore } = await import('./auth')
    return { store: useAuthStore(), channel: FakeChannel.instances[FakeChannel.instances.length - 1]! }
  }

  it('reloads only when another tab changed who is signed in', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    const { store, channel } = await freshStore()

    // Signed out (e.g. on /login): nothing to protect
    channel.onmessage!({ data: { agentId: 'b' } })
    store.currentAgent = { id: 'a' } as typeof store.currentAgent
    channel.onmessage!({ data: { agentId: 'a' } })
    expect(reload).not.toHaveBeenCalled()

    channel.onmessage!({ data: { agentId: 'b' } })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('announces a login and a deliberate logout, but not a tab merely finding no session', async () => {
    const { store, channel } = await freshStore()

    await store.login({ email: 'b@example.com', password: 'x' })
    expect(channel.postMessage).toHaveBeenLastCalledWith({ agentId: 'b' })

    await store.logout(false)
    expect(channel.postMessage).toHaveBeenCalledTimes(1)

    store.currentAgent = { id: 'b' } as typeof store.currentAgent
    await store.logout()
    expect(channel.postMessage).toHaveBeenLastCalledWith({ agentId: null })
  })
})
