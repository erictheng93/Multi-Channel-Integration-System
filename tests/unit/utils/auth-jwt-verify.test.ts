import { describe, it, expect } from 'vitest'
import { signJWT, verifyJWT } from '@/utils/auth-jwt'

const SECRET = 'test-secret'
const b64url = (s: string) => btoa(s).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
const claims = { userId: 'agent-1', email: 'a@example.com', role: 'agent', type: 'refresh' } as unknown as Parameters<typeof signJWT>[0]

async function hs256(headerB64: string, payloadB64: string, secret = SECRET) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${headerB64}.${payloadB64}`))
  return b64url(String.fromCharCode(...new Uint8Array(sig)))
}

describe('verifyJWT', () => {
  it('accepts a token minted by signJWT', async () => {
    const payload = await verifyJWT(await signJWT(claims, SECRET), SECRET)
    expect(payload).toMatchObject({ userId: 'agent-1', type: 'refresh' })
  })

  it('rejects alg none', async () => {
    const [, payloadB64] = (await signJWT(claims, SECRET)).split('.')
    const token = `${b64url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${payloadB64}.`
    await expect(verifyJWT(token, SECRET)).rejects.toThrow()
  })

  it('rejects a header that is not HS256 even when the HMAC is valid', async () => {
    const [, payloadB64] = (await signJWT(claims, SECRET)).split('.')
    const headerB64 = b64url(JSON.stringify({ alg: 'HS512', typ: 'JWT' }))
    const token = `${headerB64}.${payloadB64}.${await hs256(headerB64, payloadB64!)}`
    await expect(verifyJWT(token, SECRET)).rejects.toThrow('Unsupported JWT algorithm')
  })

  it('rejects a tampered payload', async () => {
    const [headerB64, , sig] = (await signJWT(claims, SECRET)).split('.')
    const forged = b64url(JSON.stringify({ ...claims, role: 'admin', exp: Math.floor(Date.now() / 1000) + 3600 }))
    await expect(verifyJWT(`${headerB64}.${forged}.${sig}`, SECRET)).rejects.toThrow('Invalid JWT signature')
  })

  it('rejects a token signed with another secret', async () => {
    await expect(verifyJWT(await signJWT(claims, 'other-secret'), SECRET)).rejects.toThrow('Invalid JWT signature')
  })

  it('rejects an expired token', async () => {
    await expect(verifyJWT(await signJWT(claims, SECRET, -10), SECRET)).rejects.toThrow('expired')
  })
})
