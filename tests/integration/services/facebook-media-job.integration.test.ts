// The Facebook variant of the media_processing job: real SQLite, only the download is stubbed.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Sqlite from 'better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';

const { download, broadcast } = vi.hoisted(() => ({ download: vi.fn(), broadcast: vi.fn() }));
vi.mock('@/utils/file-storage', () => ({ processFacebookMediaMessage: download }));
vi.mock('@/services/websocket-broadcast-service', () => ({
  WebSocketBroadcastService: vi.fn(function () { return { broadcastMessageEvent: broadcast }; }),
}));

import { fileAttachments } from '@/db/schema';
import { LineMessageQueueConsumer } from '@/modules/queue/handlers/line-message-queue';
import { d1Of } from '../../helpers/sqlite-d1';

const job = (platformFileId: string) => ({
  body: {
    type: 'media_processing', platform: 'facebook', messageId: 'msg-1', conversationId: 'conv-1',
    mediaUrl: `https://cdn.example/${platformFileId}`, attachmentType: 'image', platformFileId, enqueuedAt: 0,
  },
  attempts: 1, ack: vi.fn(), retry: vi.fn(),
});

describe('Facebook media queue job', () => {
  let sqlite: Sqlite.Database;
  let consumer: LineMessageQueueConsumer;
  const run = (message: ReturnType<typeof job>) => consumer.processBatch({ messages: [message] } as never);
  const rowIds = () => (sqlite.prepare('SELECT id FROM file_attachments ORDER BY id').all() as { id: string }[]).map((r) => r.id);

  beforeEach(() => {
    vi.clearAllMocks();
    sqlite = new Sqlite(':memory:');
    const table = getTableConfig(fileAttachments);
    sqlite.exec(`CREATE TABLE file_attachments (${table.columns.map((c) =>
      `"${c.name}" ${c.getSQLType()}${c.primary ? ' PRIMARY KEY' : ''}`).join(', ')})`);
    consumer = new LineMessageQueueConsumer({ DB: d1Of(sqlite) } as never);
    download.mockResolvedValue({ id: 'uuid', filename: 'a.jpg', mimeType: 'image/jpeg', size: 1, url: 'u', r2Key: 'k' });
  });

  it('retries a failed download', async () => {
    download.mockResolvedValue(null);
    const message = job('mid-1');

    await run(message);

    expect(message.retry).toHaveBeenCalledOnce();
    expect(message.ack).not.toHaveBeenCalled();
    expect(rowIds()).toEqual([]);
  });

  it('stores each file once under its platform id and announces all files of the message', async () => {
    await run(job('mid-1'));
    const second = job('mid-1_1');
    await run(second);
    await run(job('mid-1')); // redelivered

    expect(rowIds()).toEqual(['mid-1', 'mid-1_1']);
    expect(download).toHaveBeenCalledTimes(2);
    expect(second.ack).toHaveBeenCalledOnce();
    expect(broadcast.mock.lastCall?.[0].data.file_attachments.map((r: { id: string }) => r.id)).toEqual(['mid-1', 'mid-1_1']);
  });
});
