import { beforeEach, describe, expect, it, vi } from 'vitest';

const existingAttachment = {
  id: 'existing-att-1',
  messageId: 'msg-1',
  filename: 'existing.jpg',
  mimeType: 'image/jpeg',
  fileSize: 1234,
  fileUrl: 'https://example.com/existing.jpg',
  r2Key: 'media/line/2026/6/existing-att-1.jpg',
  createdAt: '2026-06-30T00:00:00.000Z',
};

const mockExistingGet = vi.fn();
const mockInsertValues = vi.fn().mockResolvedValue({ success: true });
const mockProcessLineMediaMessage = vi.fn();
const mockProcessFacebookMediaMessage = vi.fn();
const mockUpdateSet = vi.fn(() => ({ where: vi.fn() }));

vi.mock('@/db/drizzle-factory', () => ({
  createDbClient: vi.fn(() => ({
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          get: mockExistingGet,
        })),
      })),
    })),
    insert: vi.fn(() => ({
      values: mockInsertValues,
    })),
    update: vi.fn(() => ({
      set: mockUpdateSet,
    })),
  })),
}));

vi.mock('@/utils/file-storage', () => ({
  processLineMediaMessage: mockProcessLineMediaMessage,
  processFacebookMediaMessage: mockProcessFacebookMediaMessage,
}));

vi.mock('@/utils/timestamp', () => ({
  nowISO: vi.fn(() => '2026-06-30T00:00:00.000Z'),
}));

vi.mock('@/utils/logger', () => ({
  createContextLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  })),
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((left, right) => ({ left, right })),
}));

vi.mock('@/db/schema', () => ({
  fileAttachments: {
    messageId: 'message_id',
  },
  messages: { id: 'id', content: 'content' },
}));

import { processFacebookMedia, processLineMedia } from '@/modules/integrations/services/webhook-media-service';
import { InboundMediaTooLargeError } from '@/utils/inbound-media-errors';

describe('processLineMedia', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExistingGet.mockResolvedValue(null);
    mockInsertValues.mockResolvedValue({ success: true });
    mockProcessLineMediaMessage.mockResolvedValue({
      id: 'new-att-1',
      filename: 'new.jpg',
      mimeType: 'image/jpeg',
      size: 5678,
      url: 'https://example.com/new.jpg',
      r2Key: 'media/line/2026/6/new-att-1.jpg',
    });
  });

  it('returns existing attachment and skips LINE download when message was already processed', async () => {
    mockExistingGet.mockResolvedValue(existingAttachment);

    const result = await processLineMedia({ DB: {} } as any, 'msg-1', 'line-msg-1', 'image');

    expect(result).toEqual([existingAttachment]);
    expect(mockProcessLineMediaMessage).not.toHaveBeenCalled();
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it('downloads once and stores exactly one attachment row on first delivery', async () => {
    const result = await processLineMedia({ DB: {} } as any, 'msg-1', 'line-msg-1', 'image');

    expect(mockProcessLineMediaMessage).toHaveBeenCalledTimes(1);
    expect(mockInsertValues).toHaveBeenCalledTimes(1);
    expect(mockInsertValues).toHaveBeenCalledWith(expect.objectContaining({ id: 'new-att-1', messageId: 'msg-1', r2Key: 'media/line/2026/6/new-att-1.jpg' }));
    expect(result).toEqual([expect.objectContaining({ id: 'new-att-1', messageId: 'msg-1' })]);
  });

  it('notes on the message that a too-large file was not archived, and does not ask for a retry', async () => {
    mockExistingGet.mockResolvedValueOnce(null).mockResolvedValueOnce({ content: '[影片]' });
    mockProcessLineMediaMessage.mockRejectedValue(new InboundMediaTooLargeError(200 * 1024 * 1024));

    await expect(processLineMedia({ DB: {} } as any, 'msg-1', 'line-msg-1', 'video')).resolves.toBeNull();
    expect(mockUpdateSet).toHaveBeenCalledWith({ content: '檔案超過 200 MB，未封存 [影片]' });
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it('returns no attachment and writes no row when the download fails', async () => {
    mockProcessLineMediaMessage.mockResolvedValue(null);

    await expect(processLineMedia({ DB: {} } as any, 'msg-1', 'line-msg-1', 'image')).resolves.toEqual([]);
    expect(mockInsertValues).not.toHaveBeenCalled();
  });
});

describe('processFacebookMedia', () => {
  it('stores the R2 key and our own copy, not the expiring Facebook URL', async () => {
    mockProcessFacebookMediaMessage.mockResolvedValue({
      id: 'fb-att-1',
      filename: 'a.jpg',
      mimeType: 'image/jpeg',
      size: 10,
      url: 'https://files.example.com/media/facebook/2026/12/fb-att-1.jpg',
      r2Key: 'media/facebook/2026/12/fb-att-1.jpg',
      originalUrl: 'https://cdn.fbsbx.example/expiring',
    });

    await processFacebookMedia({ DB: {} } as any, 'msg-1', 'https://cdn.fbsbx.example/expiring', 'image', 'mid-1');

    expect(mockInsertValues).toHaveBeenLastCalledWith(expect.objectContaining({
      r2Key: 'media/facebook/2026/12/fb-att-1.jpg',
      fileUrl: 'https://files.example.com/media/facebook/2026/12/fb-att-1.jpg',
    }));
  });
});
