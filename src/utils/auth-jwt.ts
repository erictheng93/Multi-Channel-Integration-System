/**
 * JWT token creation, verification, and generation utilities
 *
 * Includes:
 * - Base64 URL encoding/decoding (UTF-8 safe)
 * - JWT signing and verification (HS256)
 * - System/monitoring token generation
 * - Batch token generation
 * - Cryptographic random string generation
 */

import type { JWTPayload } from '../types';

/**
 * UTF-8 安全的 Base64 URL 編碼
 * 使用 TextEncoder 支持所有 Unicode 字符（包括中文、emoji 等）
 * 符合 RFC 7519 (JWT) 標準
 */
function base64UrlEncode(str: string): string {
  const encoder = new TextEncoder();
  const data = encoder.encode(str);
  // 將 Uint8Array 轉為二進制字符串
  const binaryString = String.fromCharCode(...data);
  // Base64 編碼並轉換為 URL 安全格式
  return btoa(binaryString)
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * UTF-8 安全的 Base64 URL 解碼
 * 使用 TextDecoder 支持所有 Unicode 字符
 */
function base64UrlDecode(str: string): string {
  // 將 URL 安全格式轉回標準 Base64
  const base64 = str
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(str.length + (4 - str.length % 4) % 4, '=');

  // Base64 解碼為二進制字符串
  const binaryString = atob(base64);

  // 轉為 Uint8Array
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  // UTF-8 解碼
  const decoder = new TextDecoder();
  return decoder.decode(bytes);
}

// JWT 簽名和驗證
export async function signJWT(payload: Omit<JWTPayload, 'iat' | 'exp'>, secret: string, expiresIn: number = 24 * 60 * 60): Promise<string> {
  const header = {
    alg: 'HS256',
    typ: 'JWT'
  };

  const now = Math.floor(Date.now() / 1000);
  const jwtPayload = {
    ...payload,
    iat: now,
    // Millisecond issue time: iat alone cannot order a token against a same-second credential change.
    iatMs: Date.now(),
    exp: now + expiresIn
  };

  // 使用 UTF-8 安全的編碼函數
  const headerB64 = base64UrlEncode(JSON.stringify(header));
  const payloadB64 = base64UrlEncode(JSON.stringify(jwtPayload));

  const data = `${headerB64}.${payloadB64}`;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(data));

  // 使用安全的二進制數據編碼
  const signatureB64 = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

  return `${data}.${signatureB64}`;
}

export async function verifyJWT(token: string, secret: string): Promise<JWTPayload> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new Error('Invalid JWT format');
    }

    const [headerB64, payloadB64, signatureB64] = parts;

    if (!headerB64 || !payloadB64 || !signatureB64) {
      throw new Error('Invalid JWT format - missing parts');
    }

    // Pin the algorithm: signJWT only mints HS256. The HMAC check below would
    // already fail an `alg: none` or RS256 token, but reject on the header too
    // so alg confusion stays impossible if verification ever changes.
    const header: unknown = JSON.parse(base64UrlDecode(headerB64));
    if (typeof header !== 'object' || header === null || (header as { alg?: unknown }).alg !== 'HS256') {
      throw new Error('Unsupported JWT algorithm');
    }

    // 驗證簽名
    const encoder = new TextEncoder();
    const data = `${headerB64}.${payloadB64}`;
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );

    // 解碼簽名（二進制數據）
    const signatureBase64 = signatureB64
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(signatureB64.length + (4 - signatureB64.length % 4) % 4, '=');
    const signature = Uint8Array.from(atob(signatureBase64), c => c.charCodeAt(0));

    const isValid = await crypto.subtle.verify('HMAC', key, signature, encoder.encode(data));
    if (!isValid) {
      throw new Error('Invalid JWT signature');
    }

    // 使用 UTF-8 安全的解碼函數解析 payload
    const payload = JSON.parse(base64UrlDecode(payloadB64));

    // 檢查過期時間
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp && payload.exp < now) {
      throw new Error('JWT token expired');
    }

    return payload;
  } catch (error) {
    throw new Error(`JWT verification failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
}

/**
 * What counts as an access token, with no I/O: signature checked by verifyJWT,
 * then type 'access' (allowlist) and a jti so the KV revocation list can kill
 * it. Shared by the Worker auth middleware and the Durable Objects so the rule
 * is defined once. Revocation and token-epoch checks need KV and live in
 * validateAccessTokenPayload (src/middleware/auth.ts).
 */
export function assertAccessTokenClaims(payload: JWTPayload): void {
  if (payload.type === 'refresh') {
    throw Object.assign(new Error('Refresh token cannot be used to access this resource'), {
      status: 401,
      code: 'REFRESH_TOKEN_NOT_ALLOWED'
    });
  }
  if (payload.type === 'temp_password_change') {
    throw Object.assign(new Error('Temporary password-change token cannot be used to access this resource'), {
      status: 401,
      code: 'TEMP_TOKEN_NOT_ALLOWED'
    });
  }
  // Allowlist: only tokens explicitly minted as access tokens may pass, and
  // every accepted token must carry a jti so the KV revocation list can kill
  // it. Untyped or jti-less tokens (any legacy or ad-hoc mint) are rejected —
  // a blocklist of known-bad classes lets unknown classes through.
  if (payload.type !== 'access') {
    throw Object.assign(new Error('Token class is not allowed to access this resource'), {
      status: 401,
      code: 'TOKEN_CLASS_NOT_ALLOWED'
    });
  }
  if (!payload.jti) {
    throw Object.assign(new Error('Token is missing a revocation id (jti)'), {
      status: 401,
      code: 'TOKEN_JTI_REQUIRED'
    });
  }
}

// Per-user "tokens valid after" epoch in ms (KV, no migration). Password change/reset
// writes it; /refresh and access-token validation reject tokens issued before it.
// TTL covers the longest token life (7-day refresh), after which no older token can exist.
const TOKEN_EPOCH_TTL = 8 * 24 * 60 * 60;
const tokenEpochKey = (userId: string | number) => `tokens-valid-after:${userId}`;

export async function bumpTokensValidAfter(cache: KVNamespace, userId: string | number): Promise<void> {
  await cache.put(tokenEpochKey(userId), String(Date.now()), { expirationTtl: TOKEN_EPOCH_TTL });
}

/** True when the token was issued before the user's last credential change. Throws if KV is unreadable (callers fail closed). */
export async function isIssuedBeforeTokenEpoch(cache: KVNamespace, payload: { userId: string | number; iat?: number; iatMs?: number }): Promise<boolean> {
  const raw = await cache.get(tokenEpochKey(payload.userId));
  if (!raw) return false;
  if (typeof payload.iat !== 'number') return true;
  // Tokens without iatMs predate it; their earliest possible issue time is iat seconds.
  const issuedMs = payload.iatMs ?? payload.iat * 1000;
  // Epochs written before the ms switch are in seconds (< 1e11) and already hold bumpSecond + 1,
  // so a token issued in exactly that second is valid: keep the strict comparison for them.
  if (Number(raw) < 1e11) return issuedMs < Number(raw) * 1000;
  // <=: a tie is ambiguous, and revocation must win it. A login can never share the bump's
  // millisecond (password verification alone takes far longer), so no valid token is lost.
  return issuedMs <= Number(raw);
}

// 生成隨機字符串 - 使用加密安全的隨機數生成器 (CSPRNG)
export function generateRandomString(length: number = 32): string {
  // 使用 crypto.getRandomValues() 生成加密安全的隨機字節
  // 每個字符需要 ~6 bits (log2(62) ≈ 5.95)，但我們使用字節 (8 bits) 來確保均勻分布
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const charsLength = chars.length; // 62

  // 生成足夠的隨機字節（每個字符至少需要 1 字節）
  const randomBytes = new Uint8Array(length);
  crypto.getRandomValues(randomBytes);

  let result = '';
  for (let i = 0; i < length; i++) {
    // 使用模運算將字節映射到字符集，確保均勻分布
    result += chars.charAt(randomBytes[i] % charsLength);
  }

  return result;
}

// Phase 2 監控系統 JWT 令牌管理
export async function generateSystemToken(
  userId: string,
  role: 'admin' | 'agent',
  displayName: string,
  teamId: number,
  secret: string,
  expiresIn: number = 3600 // 1 小時默認
): Promise<string> {
  const payload = {
    userId,
    username: userId, // Use userId as username for system tokens
    displayName,
    role,
    primaryTeamId: teamId,
    // Auth surfaces enforce a `type: 'access'` + jti allowlist; system tokens
    // must carry both to authenticate and to be revocable via `revoked:{jti}`.
    type: 'access' as const,
    jti: crypto.randomUUID()
  };

  return await signJWT(payload, secret, expiresIn);
}
