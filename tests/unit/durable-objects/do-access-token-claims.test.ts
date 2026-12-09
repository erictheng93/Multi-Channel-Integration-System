import { describe, it, expect } from 'vitest'
import { signJWT, assertAccessTokenClaims } from '@/utils/auth-jwt'
import { UserConnectionSecurity } from '@/durable-objects/user-connection-security'
import { RoomAuthService } from '@/durable-objects/services/room-auth-service'
import type { RoomContext, RoomHelpers } from '@/durable-objects/services/room-helpers'
import type { JWTPayload } from '@/types'

const SECRET = 'test-secret'
type Claims = Parameters<typeof signJWT>[0]
const base = { userId: 'agent-1', email: 'a@example.com', role: 'agent' }
const mint = (extra: Record<string, unknown>) => signJWT({ ...base, ...extra } as unknown as Claims, SECRET)

const access = () => mint({ type: 'access', jti: 'jti-1' })
const refresh = () => mint({ type: 'refresh', jti: 'jti-2' })
const noJti = () => mint({ type: 'access' })

describe('assertAccessTokenClaims', () => {
  it('accepts type access with a jti', () => {
    expect(() => assertAccessTokenClaims({ ...base, type: 'access', jti: 'x' } as unknown as JWTPayload)).not.toThrow()
  })
  it.each([
    ['refresh', { type: 'refresh', jti: 'x' }, 'REFRESH_TOKEN_NOT_ALLOWED'],
    ['temp password change', { type: 'temp_password_change', jti: 'x' }, 'TEMP_TOKEN_NOT_ALLOWED'],
    ['untyped', { jti: 'x' }, 'TOKEN_CLASS_NOT_ALLOWED'],
    ['missing jti', { type: 'access' }, 'TOKEN_JTI_REQUIRED'],
  ])('rejects %s', (_name, extra, code) => {
    expect(() => assertAccessTokenClaims({ ...base, ...extra } as unknown as JWTPayload)).toThrow(expect.objectContaining({ code }))
  })
})

describe('UserConnection DO token check', () => {
  const security = new UserConnectionSecurity()
  const check = async (token: string) => security.verifyAuthToken(token, 'agent-1', { JWT_SECRET: SECRET })

  it('accepts an access token for the same user', async () => {
    expect(await check(await access())).toBe(true)
  })
  it('rejects a refresh token and a jti-less token', async () => {
    expect(await check(await refresh())).toBe(false)
    expect(await check(await noJti())).toBe(false)
  })
})

describe('ConversationRoom DO token check', () => {
  const service = new RoomAuthService({ env: { JWT_SECRET: SECRET } } as unknown as RoomContext, {} as RoomHelpers)
  const connect = async (token: string) =>
    service.authenticateFullMode(new URL(`https://conversation-room/connect?token=${token}&userId=spoofed&role=admin`), new Request('https://x'))

  it('takes identity from the verified token, not the query string', async () => {
    expect(await connect(await access())).toMatchObject({ success: true, userId: 'agent-1', role: 'agent' })
  })
  it('no longer accepts a challenge id + signature instead of a token', async () => {
    const result = await service.authenticateFullMode(
      new URL('https://conversation-room/connect?challengeId=c&signature=s&userId=spoofed&role=admin'), new Request('https://x'))
    expect(result).toMatchObject({ success: false, status: 400 })
  })
  it('rejects a refresh token and a jti-less token', async () => {
    expect(await connect(await refresh())).toMatchObject({ success: false, status: 401 })
    expect(await connect(await noJti())).toMatchObject({ success: false, status: 401 })
  })
})
