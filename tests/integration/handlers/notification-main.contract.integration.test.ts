import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

const mocks = vi.hoisted(() => ({
  mockGetByQuery: vi.fn(),
  mockMarkAsRead: vi.fn(),
  mockMarkAllAsRead: vi.fn(),
  mockDelete: vi.fn(),
  mockGetStats: vi.fn(),
  mockGetUnreadCount: vi.fn(),
  mockGetRecentNotifications: vi.fn(),
  mockKvGet: vi.fn(),
  mockKvPut: vi.fn()
}));

const {
  mockGetByQuery,
  mockMarkAsRead,
  mockMarkAllAsRead,
  mockDelete,
  mockGetStats,
  mockGetUnreadCount,
  mockGetRecentNotifications,
  mockKvGet,
  mockKvPut
} = mocks;

vi.mock('@/middleware/auth', () => ({
  jwtAuth: vi.fn(async (c: any, next: any) => {
    c.set('jwtPayload', { userId: '42', role: 'admin' });
    c.set('user', { id: '42', role: 'admin' });
    await next();
  })
}));

vi.mock('@modules/notifications/services/notification-service', () => ({
  NotificationService: vi.fn().mockImplementation(function () {
    return {
    getByQuery: mocks.mockGetByQuery,
    markAsRead: mocks.mockMarkAsRead,
    markAllAsRead: mocks.mockMarkAllAsRead,
    delete: mocks.mockDelete,
    getStats: mocks.mockGetStats,
    getUnreadCount: mocks.mockGetUnreadCount,
    getRecentNotifications: mocks.mockGetRecentNotifications
    };
  })
}));

vi.mock('@modules/notifications/services/notification-channel-service', () => ({
  NotificationChannelService: vi.fn().mockImplementation(function () {
    return {};
  })
}));

vi.mock('@modules/notifications/utils/notification-validator', () => ({
  NotificationValidationError: class NotificationValidationError extends Error {
    errors: Array<{ field: string; message: string }>;

    constructor(errors: Array<{ field: string; message: string }>) {
      super('Validation failed');
      this.errors = errors;
    }
  },
  NotificationValidator: vi.fn().mockImplementation(function () {
    return {
      validateQuery: vi.fn(),
      sanitizeQuery: vi.fn(query => query)
    };
  })
}));

vi.mock('@/utils/timestamp', () => ({
  nowISO: vi.fn(() => '2026-01-15T12:00:00Z'),
  nowMs: vi.fn(() => 1768483200000)
}));

vi.mock('@/utils/logger', () => ({
  createContextLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}));

import notificationRouter from '@/modules/notifications/handlers/notification-router';
import type { Bindings } from '@/types';

function createTestApp() {
  const app = new Hono<{ Bindings: Bindings }>();
  app.use('*', async (c, next) => {
    c.env = {
      DB: {},
      CACHE: {
        get: mockKvGet,
        put: mockKvPut
      }
    } as unknown as Bindings;
    await next();
  });
  app.route('/api/notifications', notificationRouter);
  return app;
}

const notification = {
  id: 'notification-1',
  userId: 42,
  type: 'system',
  title: 'System notice',
  content: 'Maintenance window',
  priority: 'normal',
  isRead: false,
  createdAt: '2026-01-15T12:00:00Z'
};

const stats = {
  total: 1,
  unread: 1,
  badgeUnread: 1,
  byType: {
    new_message: { total: 0, unread: 0 },
    conversation_assigned: { total: 0, unread: 0 },
    conversation_transferred: { total: 0, unread: 0 },
    mention: { total: 0, unread: 0 },
    system: { total: 1, unread: 1 },
    customer_responded: { total: 0, unread: 0 },
    task_reminder: { total: 0, unread: 0 },
    agent_removed_from_team: { total: 0, unread: 0 },
    customer_followed: { total: 0, unread: 0 },
    new_conversation: { total: 0, unread: 0 }
  },
  byPriority: {
    low: { total: 0, unread: 0 },
    normal: { total: 1, unread: 1 },
    high: { total: 0, unread: 0 },
    urgent: { total: 0, unread: 0 }
  },
  timeRange: {
    today: 1,
    thisWeek: 1,
    thisMonth: 1
  }
};

describe('notification-main shared contract routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockKvGet.mockResolvedValue(null);
  });

  test('lists notifications at the notificationContracts.list path', async () => {
    mockGetByQuery.mockResolvedValueOnce({
      notifications: [notification],
      pagination: {
        page: 2,
        pageSize: 5,
        total: 1,
        totalPages: 1
      }
    });

    const res = await createTestApp().request(
      '/api/notifications?page=2&pageSize=5&type=system&isRead=false'
    );
    const body = (await res.json()) as any;

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0].id).toBe('notification-1');
    expect(mockGetByQuery).toHaveBeenCalledWith(expect.objectContaining({
      userId: '42',
      page: 2,
      pageSize: 5,
      type: 'system',
      isRead: false
    }));
  });

  test('returns notification stats and unread counts through contract routes', async () => {
    mockGetStats.mockResolvedValueOnce(stats);
    mockGetUnreadCount.mockResolvedValueOnce(3);

    const statsRes = await createTestApp().request('/api/notifications/stats');
    const statsBody = (await statsRes.json()) as any;
    expect(statsRes.status).toBe(200);
    expect(statsBody.data.total).toBe(1);

    const unreadRes = await createTestApp().request('/api/notifications/unread-count?type=system');
    const unreadBody = (await unreadRes.json()) as any;
    expect(unreadRes.status).toBe(200);
    expect(unreadBody.data).toEqual({ count: 3, type: 'system' });
  });

  test('marks, bulk marks, and deletes notifications through contract routes', async () => {
    mockMarkAsRead.mockResolvedValueOnce(true);
    mockMarkAllAsRead.mockResolvedValueOnce(4);
    mockDelete.mockResolvedValueOnce(true);

    const readRes = await createTestApp().request('/api/notifications/notification-1/read', {
      method: 'PUT'
    });
    expect(readRes.status).toBe(200);

    const markAllRes = await createTestApp().request('/api/notifications/mark-all-read', {
      method: 'PUT',
      body: JSON.stringify({ type: 'system' }),
      headers: { 'content-type': 'application/json' }
    });
    const markAllBody = (await markAllRes.json()) as any;
    expect(markAllBody.data.updated).toBe(4);

    const deleteRes = await createTestApp().request('/api/notifications/notification-1', {
      method: 'DELETE'
    });
    expect(deleteRes.status).toBe(200);
  });

  test('returns recent notifications through the contract route', async () => {
    mockGetRecentNotifications.mockResolvedValueOnce([notification]);

    const recentRes = await createTestApp().request('/api/notifications/recent?limit=3');
    expect((await recentRes.json() as any).data.count).toBe(1);
  });

  test('gets and updates notification settings at contract paths', async () => {
    mockKvGet.mockResolvedValueOnce(JSON.stringify({
      userId: 42,
      emailEnabled: true,
      pushEnabled: true,
      soundEnabled: false,
      mentionEnabled: true,
      assignmentEnabled: true,
      messageEnabled: true,
      systemEnabled: true
    }));

    const getRes = await createTestApp().request('/api/notifications/settings');
    const getBody = (await getRes.json()) as any;

    expect(getRes.status).toBe(200);
    expect(getBody.success).toBe(true);
    expect(getBody.data.userId).toBe(42);
    expect(getBody.data.soundEnabled).toBe(false);

    const updateRes = await createTestApp().request('/api/notifications/settings', {
      method: 'PUT',
      body: JSON.stringify({ soundEnabled: true, emailEnabled: false }),
      headers: { 'content-type': 'application/json' }
    });
    const updateBody = (await updateRes.json()) as any;

    expect(updateRes.status).toBe(200);
    expect(updateBody.success).toBe(true);
    expect(mockKvPut).toHaveBeenCalledWith(
      'notification_settings:42',
      expect.stringContaining('"soundEnabled":true')
    );
  });
});
