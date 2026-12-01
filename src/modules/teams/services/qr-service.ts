// QR Code Service for Teams
// 團隊 QR Code 服務
// Phase 2 優化：雙向同步機制 - teams.qrCode 欄位同步

import { createDbClient, type Database } from '@/db/drizzle-factory';
import { createContextLogger } from '@/utils/logger'

const log = createContextLogger('TeamQRService')

import { eq } from 'drizzle-orm';
import { teams } from '@/db/schema';
import { QRCodeServiceImpl } from '@/services/qrcode-service-impl';
import type { QRCodeMetadata } from '@/types/services';
import { nowISO } from '@/utils/timestamp'

export class TeamQRService {
  private db: Database;
  private kv?: KVNamespace;
  private lineBotId?: string;
  private frontendUrl?: string;

  constructor(database: D1Database, kv?: KVNamespace, lineBotId?: string, frontendUrl?: string) {
    this.db = createDbClient(database);
    this.kv = kv;
    this.lineBotId = lineBotId;
    this.frontendUrl = frontendUrl;
  }

  /**
   * 生成團隊 QR 碼
   * Phase 2 優化：生成後同步到 teams.qrCode 欄位
   * LIFF 方案：QR Code 指向 LIFF 頁面，確保 100% 團隊綁定成功率
   */
  async generateTeamQRCode(params: {
    teamId: number;
    campaignName?: string;
    description?: string;
    expiresAt?: Date;
    maxUses?: number;
    metadata?: QRCodeMetadata;
  }) {
    const metadata: { description?: string; [key: string]: unknown } = params.metadata
      ? { ...params.metadata }
      : {
          description: params.description || '',
          teamId: params.teamId,
          createdBy: 0
        };

    // 1. 生成 QR Code 並存入 qr_codes 表
    const qrCodeInfo = await QRCodeServiceImpl.generateTeamQRCode(
      this.db,
      {
        teamId: params.teamId,
        ...(params.campaignName && { campaignName: params.campaignName }),
        ...(params.expiresAt && { expiresAt: params.expiresAt }),
        ...(params.maxUses && { maxUses: params.maxUses }),
        metadata
      },
      this.kv, // 傳遞 KV 命名空間
      this.lineBotId, // 傳遞 LINE Bot ID
      this.frontendUrl // 傳遞前端 URL（用於 LIFF 方案）
    );

    // 2. 同步更新 teams.qrCode 欄位 (雙向同步機制)
    try {
      await this.db
        .update(teams)
        .set({
          qrCode: qrCodeInfo.qrCodeImageUrl,
          updatedAt: nowISO()
        })
        .where(eq(teams.id, params.teamId));

      log.info(`QR Code synced to teams table: teamId=${params.teamId}`);
    } catch (error) {
      log.error(`Sync QR Code failed: teamId=${params.teamId}`, {}, error as Error);
      // 不拋出錯誤，因為 QR Code 已成功生成並存入 qr_codes 表
      // 後續可透過資料修復腳本補救
    }

    return {
      id: qrCodeInfo.id,
      qrCode: qrCodeInfo.qrCodeImageUrl,
      lineUrl: qrCodeInfo.lineUrl,
      token: qrCodeInfo.token,
      campaignName: qrCodeInfo.campaignName,
      expiresAt: qrCodeInfo.expiresAt,
      maxUses: qrCodeInfo.maxUses,
      usageCount: qrCodeInfo.usageCount
    };
  }
}
