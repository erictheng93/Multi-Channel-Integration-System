import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { getRuntimeIntegrationStatus } from '../../../../src/modules/system/handlers/system-integrations'

const app = new Hono()
app.get('/', getRuntimeIntegrationStatus)
const get = (env: Record<string, string>) => app.request('/', {}, env as never)
const configured = { LINE_CHANNEL_SECRET: 'sec-123', LINE_CHANNEL_ACCESS_TOKEN: 'tok-456' }

afterEach(() => vi.unstubAllGlobals())

describe('runtime integration status', () => {
  it('configured and ok: bot name and basic id, no secrets', async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ displayName: 'Bot', basicId: '@abc', userId: 'U1' })))
    vi.stubGlobal('fetch', f)
    const res = await get(configured)
    const text = await res.text()
    expect(JSON.parse(text).data).toEqual({ line: { configured: true, ok: true, botName: 'Bot', basicId: '@abc' }, facebook: { configured: false } })
    expect(text).not.toContain('tok-456')
    expect(text).not.toContain('sec-123')
    expect((f.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer tok-456' })
  })

  it('configured but LINE rejects the token', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 401 })))
    const text = await (await get(configured)).text()
    expect(JSON.parse(text).data.line).toMatchObject({ configured: true, ok: false, error: expect.any(String) })
    expect(text).not.toContain('tok-456')
  })

  it('not configured: no LINE call', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    const body = await (await get({ LINE_CHANNEL_SECRET: 'only-secret' })).json() as { data: unknown }
    expect(body.data).toEqual({ line: { configured: false }, facebook: { configured: false } })
    expect(f).not.toHaveBeenCalled()
  })
})
