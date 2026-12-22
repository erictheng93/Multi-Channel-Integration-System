import { beforeAll, describe, expect, it } from 'vitest';
import { authenticateUser, hashPassword } from '@/utils/auth';
import { SYSTEM_AGENT_ID, isSystemAgentId, notSystemAgentSql } from '@/constants/system-agent';

// A D1 stub that returns one agents row for the login lookup, whatever the email is.
function dbReturning(row: Record<string, unknown>): D1Database {
  return {
    prepare: () => ({ bind: () => ({ first: async () => row }) })
  } as unknown as D1Database;
}

describe('system agent helpers', () => {
  it('has one id and one predicate', () => {
    expect(SYSTEM_AGENT_ID).toBe('system');
    expect(isSystemAgentId('system')).toBe(true);
    expect(isSystemAgentId('admin-001')).toBe(false);
    expect(notSystemAgentSql('a.id')).toBe("a.id <> 'system'");
  });
});

// One real password hash for the suite: the hash is the expensive part, and the point of the test
// is that a matching password is still refused.
let hash: string;
beforeAll(async () => {
  hash = await hashPassword('Secret#123');
});

describe('authenticateUser never signs the system actor in', () => {
  it('rejects it even when it is active and the password matches its hash', async () => {
    const db = dbReturning({
      id: 'system', email: 'system@internal', password_hash: hash, display_name: 'System', role: 'agent',
      is_active: 1, password_policy: 'changeable', created_at: 'x', updated_at: 'x'
    });
    const result = await authenticateUser(db, 'system@internal', 'Secret#123');
    expect(result.user).toBeNull();
    expect(result.accountStatus).toBe('not_found');
  });
});
