import { describe, expect, it, vi } from 'vitest'
import type { Bindings } from '@/types'
import { signFileUrl } from '@/utils/file-signed-url'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {}, RpcTarget: class {}, env: {} }))
import worker from '@/index'

const env = { FRONTEND_URL: 'https://app.example', JWT_SECRET: 'test-secret' }
const ctx = { waitUntil() {}, passThroughOnException() {} }

function request(path: string, init?: RequestInit, bindings = env) {
  return worker.fetch(new Request(new URL(path, 'https://api.example'), init), bindings as Bindings, ctx as ExecutionContext)
}

describe('deployed Worker response headers', () => {
  it.each([
    ['/api/websocket/health', 200],
    ['/api/auth/me', 401],
    ['/missing-endpoint', 404],
  ] as const)('sets HTTPS defaults on %s', async (path, status) => {
    const response = await request(path)
    expect(response.status).toBe(status)
    expect(response.headers.get('content-security-policy')).toContain("object-src 'none'")
    expect(response.headers.get('strict-transport-security')).toContain('max-age=')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('covers early CORS responses and omits HSTS on plain HTTP', async () => {
    const preflight = await request('/api/auth/me', { method: 'OPTIONS', headers: { Origin: env.FRONTEND_URL } })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(env.FRONTEND_URL)
    expect(preflight.headers.has('strict-transport-security')).toBe(true)
    const http = await request('http://api.example/api/auth/me')
    expect(http.headers.has('strict-transport-security')).toBe(false)
    expect(http.headers.has('content-security-policy')).toBe(true)
  })

  it('preserves the file proxy sandbox and the streamed response', async () => {
    const { sig, exp } = await signFileUrl('media/test.html', env.JWT_SECRET, 60, 'public')
    const bindings = { ...env, R2_BUCKET: { get: async () => ({
      body: 'example', size: 7, httpMetadata: { contentType: 'text/html' }
    }) } }
    const response = await request(`/api/files/public/media/test.html?sig=${sig}&exp=${exp}`, {}, bindings)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toContain('sandbox')
    expect(response.headers.has('strict-transport-security')).toBe(true)
    expect(await response.text()).toBe('example')
  })
})
