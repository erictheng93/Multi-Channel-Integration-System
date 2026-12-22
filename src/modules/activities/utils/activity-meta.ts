import type { Context } from 'hono'
import type { CreateActivityRequest } from '../types/interfaces'

/** Who did it and from where, for a route behind jwtAuth. */
export function activityMeta(
  c: Context
): Pick<CreateActivityRequest, 'userId' | 'userName' | 'userRole' | 'ipAddress' | 'userAgent'> {
  const user = c.get('user')
  return {
    userId: String(user.id),
    userName: user.displayName || user.email || String(user.id),
    userRole: user.role,
    ipAddress: c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For'),
    userAgent: c.req.header('User-Agent')
  }
}
