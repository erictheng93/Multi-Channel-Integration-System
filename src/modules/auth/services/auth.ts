// Auth service, single source of truth: src/utils/auth (with auth-jwt.ts and
// auth-password.ts). This module used to carry a full copy that drifted
// (getUserById lost the deletedAt filter, canAccessTeam gained a
// primaryTeamId fallback), so a security fix in one copy could miss the
// other. Keep this file a pure re-export: do not add logic here.
export {
  signJWT,
  verifyJWT,
  generateRandomString,
  generateSystemToken,
  hashPassword,
  verifyPassword,
  getUserById,
  authenticateUser,
  authenticateUserByEmail,
  hasPermission,
  canAccessTeam,
  createSession,
  getSession,
  deleteSession
} from '@/utils/auth';
export { isLegacySha256Hash } from '@/utils/auth-password';
