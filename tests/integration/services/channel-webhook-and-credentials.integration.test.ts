// Channel webhook URLs and credential preservation on update: real SQLite, real encryption.
import { beforeEach, describe, expect, it } from 'vitest';
import Sqlite from 'better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { channelIntegrations } from '@/db/schema';
import { resetEncryptionService } from '@/services/encryption-service';
import { ChannelService } from '@modules/integrations/services/channel-service';
import type { Bindings } from '@/types';
import { d1Of } from '../../helpers/sqlite-d1';

const BASE = 'https://api.example.com';
let sqlite: Sqlite.Database;

// The encryption service is a per-isolate singleton: reset it so each call gets the key it asks for
const service = (key = 'k'.repeat(32)) => {
  resetEncryptionService();
  return new ChannelService({ DB: d1Of(sqlite), BACKEND_URL: BASE, ENCRYPTION_KEY: key } as unknown as Bindings);
};
const storedCredentials = () =>
  (sqlite.prepare('SELECT credentials FROM channel_integrations').get() as { credentials: string }).credentials;
const createLine = () => service().createChannel({
  teamId: 1, platform: 'line', lineConfig: { channelId: 'c', channelAccessToken: 'tok', channelSecret: 'sec' },
});

beforeEach(() => {
  sqlite = new Sqlite(':memory:');
  const table = getTableConfig(channelIntegrations);
  sqlite.exec(`CREATE TABLE channel_integrations (${table.columns.map((c) =>
    `"${c.name}" ${c.getSQLType()}${c.primary ? ' PRIMARY KEY' : ''}`).join(', ')})`);
});

describe('channel webhook URL', () => {
  it.each([
    ['line', `${BASE}/api/webhook`],
    ['facebook', `${BASE}/api/webhooks/facebook`],
    ['shopee', `${BASE}/api/webhook/shopee`],
    ['whatsapp', undefined],
  ])('reads the real %s route for a channel stored with the old URL', async (platform, url) => {
    sqlite.prepare("INSERT INTO channel_integrations (id, team_id, platform, webhook_config) VALUES (1, 1, ?, ?)")
      .run(platform, JSON.stringify({ url: `${BASE}/api/webhooks/${platform}/1/abc` }));

    for (const channel of [await service().getChannel(1), ...await service().getChannelsByTeam()]) {
      expect(JSON.parse(channel!.webhookConfig!).url).toBe(url);
    }
  });

  it('returns the real route on create', async () => {
    expect((await createLine()).webhookUrl).toBe(`${BASE}/api/webhook`);
  });
});

describe('updateChannel credentials', () => {
  it('leaves the ciphertext alone when no new secret is given, even if it cannot be decrypted', async () => {
    await createLine();
    const before = storedCredentials();

    const result = await service('x'.repeat(32)).updateChannel({ channelId: 1, lineConfig: { channelId: 'c2' } });

    expect(result.success).toBe(true);
    expect(storedCredentials()).toBe(before);
  });

  it('refuses a partial secret change when the old secrets cannot be decrypted', async () => {
    await createLine();
    const before = storedCredentials();

    const result = await service('x'.repeat(32)).updateChannel({ channelId: 1, lineConfig: { channelSecret: 'new' } });

    expect(result).toMatchObject({ success: false, error: expect.stringContaining('無法解密') });
    expect(storedCredentials()).toBe(before);
  });

  it('accepts a full replacement when the old secrets cannot be decrypted', async () => {
    await createLine();
    const before = storedCredentials();

    const result = await service('x'.repeat(32))
      .updateChannel({ channelId: 1, lineConfig: { channelAccessToken: 'a', channelSecret: 'b' } });

    expect(result.success).toBe(true);
    expect(storedCredentials()).not.toBe(before);
  });
});
