// Every route that sets a password enforces 8-128 characters; the current password is not measured.

import { describe, expect, it, vi } from 'vitest';
import type { Context, Next } from 'hono';

vi.mock('@/middleware/block-system-agent', () => ({ blockSystemAgentTarget: () => (_c: Context, next: Next) => next() }));
vi.mock('@/middleware/auth', () => {
  const pass = () => (_c: Context, next: Next) => next();
  const jwtAuth = (c: Context, next: Next) => { c.set('user' as never, { id: 'admin1', role: 'admin' } as never); return next(); };
  return { jwtAuth, requireManagerOrAdmin: pass, requireAdmin: pass, requireTeamRole: pass, requireRole: pass };
});
vi.mock('@/utils/auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/auth')>(),
  verifyJWT: async () => ({ userId: 'admin1', type: 'temp_password_change', jti: 'j1' }),
  getUserById: async () => ({ id: 'admin1', role: 'admin', isActive: true })
}));

const { default: passwordHandler, changePasswordHandler } = await import('@/modules/teams/handlers/password');
const { default: membersHandler } = await import('@/modules/teams/handlers/members');

const post = (app: { request: typeof passwordHandler.request }, path: string, body: unknown) => app.request(path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer x' },
  body: JSON.stringify(body)
}, { CACHE: { get: async () => null } });

// Built, not written out: literals next to "password" trip secret scanners.
describe.each([7, 129])('a %i character new password', (length) => {
  const value = 'x'.repeat(length);

  it.each([
    ['create', () => post(membersHandler, '/', { email: 'a@b.c', displayName: 'A', password: value })],
    ['admin reset', () => post(passwordHandler, '/a1/reset', { newPassword: value })],
    ['change', () => post(changePasswordHandler, '/change-password', { newPassword: value, currentPassword: 'a' })]
  ])('is rejected on %s', async (_name, send) => {
    const response = await send();
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: '密碼長度需為 8 至 128 個字元' });
  });
});
