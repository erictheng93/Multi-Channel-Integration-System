import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

const mockUploadFile = vi.fn();

vi.mock('@modules/file-management/middleware/file-auth', () => ({
  // ownership/visibility is covered in tests/unit/security/file-serving-f05-f16-f18.test.ts
  canDeleteFile: vi.fn(async () => 'ok'),
  checkConversationBinding: vi.fn(async () => null)
}));

vi.mock('@/middleware/auth', () => ({
  jwtAuth: vi.fn(async (c: any, next: any) => {
    c.set('jwtPayload', { userId: 'agent-1', role: 'agent' });
    c.set('user', { id: 'agent-1', role: 'agent' });
    await next();
  })
}));

vi.mock('@modules/file-management/services/file-service', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      uploadFile: mockUploadFile
    };
  })
}));

vi.mock('@/utils/logger', () => ({
  createContextLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}));

vi.mock('@/utils/timestamp', () => ({
  nowISO: vi.fn(() => '2026-01-15T12:00:00Z'),
  nowMs: vi.fn(() => 1768483200000)
}));

import fileMainHandler from '@/modules/file-management/handlers/file-main';
import type { Bindings } from '@/types';

function createTestApp() {
  const app = new Hono<{ Bindings: Bindings }>();
  app.use('*', async (c, next) => {
    c.env = {
      DB: {},
      CACHE: {},
      R2_BUCKET: {}
    } as Bindings;
    await next();
  });
  app.route('/api/files', fileMainHandler);
  return app;
}

describe('file-main shared contract routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('accepts file upload at the fileContracts.uploadFile path', async () => {
    mockUploadFile.mockResolvedValueOnce({
      success: true,
      file: {
        id: 'file-1',
        filename: 'hello.txt',
        size: 5,
        mimeType: 'text/plain',
        url: '/files/hello.txt',
        publicUrl: '/public/hello.txt',
        type: 'document',
        createdAt: '2026-01-15T12:00:00Z'
      }
    });

    const formData = new FormData();
    formData.append('file', new File(['hello'], 'hello.txt', { type: 'text/plain' }));
    formData.append('platform', 'system');

    const res = await createTestApp().request('/api/files/upload', {
      method: 'POST',
      body: formData
    });
    const body = (await res.json()) as any;

    expect(res.status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.data.fileId).toBe('file-1');
    expect(mockUploadFile).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'hello.txt',
      mimeType: 'text/plain',
      platform: 'system',
      uploadedBy: 'agent-1'
    }));
  });
});
