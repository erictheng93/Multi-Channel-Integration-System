/**
 * Customer Main Handler Integration Tests
 *
 * Tests HTTP-level behavior of customer-main.ts endpoints:
 * - GET /api/customers — list all customers
 * - GET /api/customers/:customerId — single customer with conversations
 * - Route priority — static/specific routes not captured by parameterized routes
 *
 * Mock strategy:
 * - vi.mock('@/middleware/auth') — bypass JWT, inject payload
 * - SQLite for customer lists, mocked database utilities for individual records
 * - vi.mock('@/db/drizzle-factory') — stub to prevent import errors from customer-tags.ts
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Hono } from 'hono';
import Database from 'better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { customers } from '@/db/schema';
import { createDbClient } from '@/db/drizzle-factory';
import { d1Of } from '../../helpers/sqlite-d1';

// ---------------------------------------------------------------------------
// Mocks (hoisted before imports)
// ---------------------------------------------------------------------------

let viewer: { role: string; allowedTeamIds?: number[] };
vi.mock('@/middleware/auth', () => ({
  jwtAuth: vi.fn((_c: any, next: any) => {
    _c.set('user', viewer);
    _c.set('jwtPayload', {
      userId: 'admin-001',
      username: 'testadmin',
      role: 'admin',
      teamId: 1,
    });
    return next();
  }),
  requireRole: vi.fn(() => (_c: any, next: any) => next()),
}));

const mockGetCustomerById = vi.fn();
const mockGetCustomerConversations = vi.fn();

vi.mock('@/utils/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/database')>()),
  getCustomerById: (...args: any[]) => mockGetCustomerById(...args),
  getCustomerConversations: (...args: any[]) => mockGetCustomerConversations(...args),
}));

// Minimal stub so customer-tags.ts can import without blowing up
vi.mock('@/db/drizzle-factory', () => ({
  createDbClient: vi.fn(() => ({
    select: vi.fn().mockReturnThis(),
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue([]),
    insert: vi.fn().mockReturnThis(),
    values: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockReturnThis(),
    all: vi.fn().mockResolvedValue([]),
  })),
}));

// ---------------------------------------------------------------------------
// Import handler after mocks
// ---------------------------------------------------------------------------

import customerHandler from '@modules/customer/handlers/customer-main';
import type { Bindings } from '@/types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockEnv() {
  return {
    DB: { prepare: vi.fn() } as unknown as D1Database,
    SESSIONS: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
    CACHE: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
    JWT_SECRET: 'test-secret',
  };
}

function createTestApp(env: ReturnType<typeof createMockEnv>) {
  const app = new Hono<{ Bindings: Bindings }>();
  app.use('*', async (c, next) => {
    c.env = env as any;
    await next();
  });
  app.route('/api/customers', customerHandler);
  return app;
}

// ---------------------------------------------------------------------------
// Sample data
// ---------------------------------------------------------------------------

const SAMPLE_CUSTOMER = {
  id: 1,
  displayName: 'John Doe',
  platform: 'line',
  platformUserId: 'U1234567890',
  createdAt: '2025-01-01T00:00:00.000Z',
};

const SAMPLE_CONVERSATIONS = [
  { id: 10, customerId: 1, status: 'active', createdAt: '2025-01-01T00:00:00.000Z' },
  { id: 11, customerId: 1, status: 'closed', createdAt: '2025-01-02T00:00:00.000Z' },
];

// ===========================================================================
// Tests
// ===========================================================================

describe('Customer Main Handler — Integration Tests', () => {
  let app: ReturnType<typeof createTestApp>;
  let env: ReturnType<typeof createMockEnv>;

  beforeEach(() => {
    // clearAllMocks keeps queued *Once values; a test whose route returns before
    // consuming one (e.g. 404) would leak it into the next test. Reset drops them.
    viewer = { role: 'admin' };
    for (const m of [mockGetCustomerById, mockGetCustomerConversations]) {
      m.mockReset();
    }
    env = createMockEnv();
    app = createTestApp(env);
  });

  // =========================================================================
  // GET /api/customers
  // =========================================================================
  describe('GET /api/customers', () => {
    let sqlite: Database.Database;

    beforeEach(async () => {
      sqlite = new Database(':memory:');
      const { columns } = getTableConfig(customers);
      sqlite.exec(`CREATE TABLE customers (${columns.map((c) => `"${c.name}"`).join(', ')})`);
      env.DB = d1Of(sqlite);
      const factory = await vi.importActual<typeof import('@/db/drizzle-factory')>('@/db/drizzle-factory');
      vi.mocked(createDbClient).mockImplementationOnce(factory.createDbClient);
    });

    afterEach(() => { sqlite.close(); });

    test('filters teams before applying pageSize and excludes deleted records', async () => {
      viewer = { role: 'agent', allowedTeamIds: [3] };
      sqlite.exec(`INSERT INTO customers (id, source_team_id, created_at, deleted_at) VALUES
        (1, NULL, 1, NULL), (2, 3, 2, NULL), (3, 4, 3, NULL), (4, NULL, 4, 4)`);

      const res = await app.request('/api/customers?pageSize=2');
      expect(res.status).toBe(200);
      const body = await res.json() as { data: { customers: { id: number }[] } };
      expect(body.data.customers.map((c) => c.id)).toEqual([2, 1]);
    });

    test('agents without teams see only shared customers', async () => {
      viewer = { role: 'agent' };
      sqlite.exec('INSERT INTO customers (id, source_team_id) VALUES (1, NULL), (2, 3)');
      const res = await app.request('/api/customers');
      expect(await res.json()).toMatchObject({ data: { customers: [{ id: 1 }], count: 1 } });
    });

    test.each([
      ['', 100], ['invalid', 100], ['0', 1], ['200', 200], ['9999', 200],
    ])('admin pageSize=%s returns %i customers', async (pageSize, expected) => {
      sqlite.exec(`WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n < 201)
        INSERT INTO customers (id, source_team_id) SELECT n, 3 FROM ids`);
      const res = await app.request(`/api/customers?pageSize=${pageSize}`);
      expect(await res.json()).toMatchObject({ data: { count: expected } });
    });

    test('should return 200 with customer list', async () => {
      sqlite.exec('INSERT INTO customers (id) VALUES (1)');

      const res = await app.request('/api/customers');
      expect(res.status).toBe(200);

      const body = await res.json() as any;
      expect(body.success).toBe(true);
      expect(body.data.customers).toHaveLength(1);
      expect(body.data.count).toBe(1);
    });

    test('should return 200 with empty list when no customers', async () => {
      const res = await app.request('/api/customers');
      expect(res.status).toBe(200);

      const body = await res.json() as any;
      expect(body.success).toBe(true);
      expect(body.data.customers).toHaveLength(0);
      expect(body.data.count).toBe(0);
    });

    test('should return 500 on database error', async () => {
      sqlite.exec('DROP TABLE customers');

      const res = await app.request('/api/customers');
      expect(res.status).toBe(500);

      const body = await res.json() as any;
      expect(body.success).toBe(false);
    });

  });

  // =========================================================================
  // GET /api/customers/:customerId
  // =========================================================================
  describe('GET /api/customers/:customerId', () => {
    test('should return 200 with customer and conversations', async () => {
      mockGetCustomerById.mockResolvedValueOnce(SAMPLE_CUSTOMER);
      mockGetCustomerConversations.mockResolvedValueOnce(SAMPLE_CONVERSATIONS);

      const res = await app.request('/api/customers/1');
      expect(res.status).toBe(200);

      const body = await res.json() as any;
      expect(body.success).toBe(true);
      expect(body.data.customer).toEqual(SAMPLE_CUSTOMER);
      expect(body.data.conversations).toHaveLength(2);
    });

    test('should return correct conversationCount', async () => {
      mockGetCustomerById.mockResolvedValueOnce(SAMPLE_CUSTOMER);
      mockGetCustomerConversations.mockResolvedValueOnce(SAMPLE_CONVERSATIONS);

      const res = await app.request('/api/customers/1');
      const body = await res.json() as any;

      expect(body.data.conversationCount).toBe(SAMPLE_CONVERSATIONS.length);
    });

    test('should return 404 when customer not found', async () => {
      mockGetCustomerById.mockResolvedValueOnce(null);

      const res = await app.request('/api/customers/999');
      expect(res.status).toBe(404);

      const body = await res.json() as any;
      expect(body.success).toBe(false);
    });

    test('should return 500 on database error', async () => {
      mockGetCustomerById.mockRejectedValueOnce(new Error('query failed'));

      const res = await app.request('/api/customers/1');
      expect(res.status).toBe(500);

      const body = await res.json() as any;
      expect(body.success).toBe(false);
    });

    test('should handle NaN customerId gracefully', async () => {
      // "abc" → parseInt → NaN → getCustomerById(DB, NaN) → null
      mockGetCustomerById.mockResolvedValueOnce(null);

      const res = await app.request('/api/customers/abc');
      // Should either 404 or 500 — not crash
      expect(res.status).toBeGreaterThanOrEqual(400);

      const body = await res.json() as any;
      expect(body.success).toBe(false);
    });
  });

  // =========================================================================
  // Route Priority
  // =========================================================================
  describe('Route Priority', () => {
    test('/tags/available should NOT be captured by /:customerId', async () => {
      // If route priority is wrong, "tags" would be treated as customerId
      // and getCustomerById would be called with NaN
      const res = await app.request('/api/customers/tags/available');

      // Should not 404 — the tags/available endpoint is registered
      expect(res.status).not.toBe(404);
      expect(mockGetCustomerById).not.toHaveBeenCalled();
    });

    test('/:customerId/tags should be a valid route (handler responds)', async () => {
      // The GET /:customerId/tags endpoint is delegated to customerTagsHandler.
      // The drizzle mock returns [] for the customer existence check, so the
      // handler returns 404 "Customer not found" — but that proves the ROUTE
      // exists (a missing route would return plain text "404 Not Found").
      const res = await app.request('/api/customers/1/tags');
      const body = await res.json() as any;

      // Handler response has success field — Hono 404 would not
      expect(body).toHaveProperty('success');
    });
  });
});
