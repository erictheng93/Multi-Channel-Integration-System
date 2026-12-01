// TeamQRService Unit Tests

import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock drizzle-orm
vi.mock('drizzle-orm/d1', () => ({
  drizzle: vi.fn(),
}));

vi.mock('drizzle-orm', () => ({
  eq: (...args: any[]) => ({ type: 'eq', args }),
  and: (...args: any[]) => ({ type: 'and', args }),
  or: (...args: any[]) => ({ type: 'or', args }),
  desc: (...args: any[]) => ({ type: 'desc', args }),
  isNull: (...args: any[]) => ({ type: 'isNull', args }),
  inArray: (...args: any[]) => ({ type: 'inArray', args }),
  sql: Object.assign((..._args: any[]) => ({ type: 'sql', as: () => ({ type: 'sql_alias' }) }), {
    raw: (..._args: any[]) => ({ type: 'sql_raw' }),
  }),
}));

// Every value passed to db.update(teams).set(...), so a test can assert what teams.qrCode became.
let setCalls: Record<string, unknown>[] = [];

function createUpdateChain() {
  const chain: Record<string, any> = {};
  chain.set = vi.fn((values: Record<string, unknown>) => { setCalls.push(values); return chain; });
  chain.where = vi.fn().mockReturnValue(chain);
  chain.returning = vi.fn().mockReturnValue(chain);
  chain.then = (resolve: (v: any) => void) => Promise.resolve(undefined).then(resolve);
  return chain;
}

const mockDb: any = {
  update: vi.fn().mockImplementation(() => createUpdateChain()),
  select: vi.fn(),
  insert: vi.fn(),
  delete: vi.fn(),
};

import { drizzle } from 'drizzle-orm/d1';
vi.mocked(drizzle).mockReturnValue(mockDb);

// Mock schema tables
vi.mock('@/db/schema', () => ({
  teams: { name: 'teams' },
  qrCodes: { name: 'qr_codes' },
  qrCodeScans: { name: 'qr_code_scans' },
}));

// Mock timestamp utility
vi.mock('@/utils/timestamp', () => ({
  nowISO: vi.fn(() => '2026-03-27T00:00:00.000Z'),
  nowMs: vi.fn(() => 1743033600000),
}));

// Mock QRCodeServiceImpl — all static methods
vi.mock('@/services/qrcode-service-impl', () => ({
  QRCodeServiceImpl: {
    generateTeamQRCode: vi.fn(),
  },
}));

import { TeamQRService } from '@/modules/teams/services/qr-service';
import { QRCodeServiceImpl } from '@/services/qrcode-service-impl';

const mockD1 = {} as D1Database;

const makeQRCodeRecord = (overrides: Record<string, any> = {}) => ({
  id: 'qr-001',
  qrCodeImageUrl: 'https://example.com/qr/qr-001.png',
  lineUrl: 'https://line.me/R/ti/p/@bot',
  token: 'tok-abc123',
  campaignName: 'Test Campaign',
  expiresAt: null,
  maxUses: null,
  usageCount: 0,
  isActive: true,
  createdAt: '2026-03-27T00:00:00.000Z',
  ...overrides,
});

describe('TeamQRService', () => {
  let service: TeamQRService;

  beforeEach(() => {
    vi.clearAllMocks();
    setCalls = [];
    mockDb.update.mockImplementation(() => createUpdateChain());
    service = new TeamQRService(mockD1, undefined, '@testbot', 'https://app.example.com');
  });

  // ── generateTeamQRCode ──────────────────────────────────────────────────────

  describe('generateTeamQRCode', () => {
    it('returns mapped QR code fields after creation', async () => {
      const record = makeQRCodeRecord();
      vi.mocked(QRCodeServiceImpl.generateTeamQRCode).mockResolvedValue(record as any);

      const result = await service.generateTeamQRCode({ teamId: 1, campaignName: 'Test Campaign' });

      expect(result).toEqual({
        id: 'qr-001',
        qrCode: 'https://example.com/qr/qr-001.png',
        lineUrl: 'https://line.me/R/ti/p/@bot',
        token: 'tok-abc123',
        campaignName: 'Test Campaign',
        expiresAt: null,
        maxUses: null,
        usageCount: 0,
      });
    });

    it('calls QRCodeServiceImpl.generateTeamQRCode with correct params', async () => {
      const record = makeQRCodeRecord();
      vi.mocked(QRCodeServiceImpl.generateTeamQRCode).mockResolvedValue(record as any);

      await service.generateTeamQRCode({
        teamId: 5,
        campaignName: 'Campaign A',
        description: 'Desc',
        maxUses: 100,
      });

      expect(QRCodeServiceImpl.generateTeamQRCode).toHaveBeenCalledWith(
        mockDb,
        expect.objectContaining({ teamId: 5, campaignName: 'Campaign A', maxUses: 100 }),
        undefined,   // kv
        '@testbot',  // lineBotId
        'https://app.example.com' // frontendUrl
      );
    });

    it('syncs qrCodeImageUrl to teams table after generation', async () => {
      const record = makeQRCodeRecord({ qrCodeImageUrl: 'https://example.com/qr/new.png' });
      vi.mocked(QRCodeServiceImpl.generateTeamQRCode).mockResolvedValue(record as any);

      await service.generateTeamQRCode({ teamId: 3 });

      expect(setCalls).toHaveLength(1);
      expect(setCalls[0]?.qrCode).toBe('https://example.com/qr/new.png');
    });

    it('still returns result even if teams table sync throws', async () => {
      const record = makeQRCodeRecord();
      vi.mocked(QRCodeServiceImpl.generateTeamQRCode).mockResolvedValue(record as any);
      mockDb.update.mockImplementationOnce(() => {
        const chain: Record<string, any> = {};
        chain.set = vi.fn().mockReturnValue(chain);
        chain.where = vi.fn().mockReturnValue(chain);
        chain.then = (_resolve: unknown, reject: (e: unknown) => void) => reject(new Error('DB error'));
        return chain;
      });

      await expect(service.generateTeamQRCode({ teamId: 1 })).resolves.toMatchObject({ id: record.id, token: record.token });
    });
  });
});
