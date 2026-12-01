// Team QR Code Management
// Handles: GET/POST /:id/qr-code/liff, GET /:id/qr-code/liff/stats

import { Hono } from 'hono';
import { generateTeamQRCode } from '@/services/liff-qrcode-service';
import { HTTP_STATUS } from '@/constants/http-status';
import type { Bindings } from '@/types';
import { globalErrorHandler } from '@/core/error-handler';
import {
  jwtAuth,
  requireTeamAccess,
  requireManagerOrAdmin
} from '@/middleware/auth';
import { requireIntId, getValidatedParam } from '@/middleware/param-validator';
import { createDbClient } from '@/db/drizzle-factory';
import { teams, teamLiffQrCodes } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { getSignedFileUrl } from '@/utils/file-url';
import { teamContracts, type ContractResponse } from '@shared/api-contracts';
import { contractJson } from '@/utils/api-contract-response';

const signLiffQrCodeUrl = async (env: Bindings, qrCodeUrl: string): Promise<string> => {
  if (!qrCodeUrl) {
    return qrCodeUrl;
  }

  if (qrCodeUrl.includes('/api/files/public/') && qrCodeUrl.includes('sig=')) {
    return qrCodeUrl;
  }

  if (qrCodeUrl.includes('/api/r2-public/') && qrCodeUrl.includes('sig=')) {
    return qrCodeUrl;
  }

  try {
    const parsed = new URL(qrCodeUrl);
    const storageCandidates = [
      env.STORAGE_PUBLIC_URL,
      env.R2_PUBLIC_URL,
      env.R2_PUBLIC_DOMAIN,
      env.R2_CUSTOM_DOMAIN
    ]
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .map((value) => value.includes('://') ? value.replace(/\/$/, '') : `https://${value.replace(/\/$/, '')}`);

    const candidatePath = parsed.pathname.startsWith('/') ? parsed.pathname.replace(/\/+$/, '') : `/${parsed.pathname.replace(/\/+$/, '')}`;

    for (const candidate of storageCandidates) {
      try {
        const base = new URL(candidate);
        const basePath = base.pathname && base.pathname !== '/' ? base.pathname.replace(/\/+$/, '') : '';
        if (parsed.host !== base.host) {
          continue;
        }
        if (basePath && !candidatePath.startsWith(basePath)) {
          continue;
        }
        const key = parsed.pathname.startsWith(basePath || '/') ? parsed.pathname.slice((basePath || '').length).replace(/^\/+/, '') : '';
        if (key) {
          return await getSignedFileUrl(env, key);
        }
      } catch {
        // continue to next storage candidate
      }
    }

    if (candidatePath.startsWith('/api/files/public/')) {
      const key = candidatePath.replace('/api/files/public/', '');
      return await getSignedFileUrl(env, key);
    }

    if (candidatePath.startsWith('/api/r2-public/')) {
      const key = candidatePath.replace('/api/r2-public/', '');
      return await getSignedFileUrl(env, key);
    }
  } catch {
    // ignore parse errors and keep fallback
  }

  return qrCodeUrl;
};

const app = new Hono<{ Bindings: Bindings }>();

// ==================== 4-segment routes (most specific first) ====================

// Get LIFF QR Code statistics
app.get('/:id/qr-code/liff/stats', jwtAuth, requireTeamAccess('id'), requireIntId(), async (c) => {
  try {
    const teamId = getValidatedParam<number>(c, 'id');
    const db = createDbClient(c.env.DB);

    const liffQrCode = await db
      .select()
      .from(teamLiffQrCodes)
      .where(eq(teamLiffQrCodes.teamId, teamId))
      .get();

    if (!liffQrCode) {
      return c.json({
        success: false,
        error: 'No LIFF QR code found for this team'
      }, HTTP_STATUS.NOT_FOUND);
    }

    // Get customer team assignments count (from Migration 0031)
    const { customerTeamAssignments } = await import('@/db/schema');
    const assignments = await db
      .select()
      .from(customerTeamAssignments)
      .where(eq(customerTeamAssignments.teamId, teamId))
      .all();

    return contractJson(c, teamContracts.getLiffQRStats, {
      success: true,
      data: {
        scanCount: liffQrCode.scanCount || 0,
        assignmentCount: assignments.length,
        createdAt: liffQrCode.createdAt,
        lastScannedAt: liffQrCode.updatedAt,
        isActive: liffQrCode.isActive
      }
    } as ContractResponse<typeof teamContracts.getLiffQRStats>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

// ==================== 3-segment routes ====================

// Get team LIFF QR Code
app.get('/:id/qr-code/liff', jwtAuth, requireTeamAccess('id'), requireIntId(), async (c) => {
  try {
    const teamId = getValidatedParam<number>(c, 'id');
    const db = createDbClient(c.env.DB);

    const liffQrCode = await db
      .select()
      .from(teamLiffQrCodes)
      .where(eq(teamLiffQrCodes.teamId, teamId))
      .get();

    if (!liffQrCode) {
      return c.json({
        success: false,
        error: 'No LIFF QR code found for this team'
      }, HTTP_STATUS.NOT_FOUND);
    }

    return contractJson(c, teamContracts.getLiffQRCode, {
      success: true,
      data: {
        id: liffQrCode.id,
        liffUrl: liffQrCode.liffUrl,
        qrCodeUrl: await signLiffQrCodeUrl(c.env, liffQrCode.qrCodeUrl),
        scanCount: liffQrCode.scanCount || 0,
        isActive: liffQrCode.isActive,
        createdAt: liffQrCode.createdAt,
        updatedAt: liffQrCode.updatedAt
      }
    } as ContractResponse<typeof teamContracts.getLiffQRCode>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

// Generate or regenerate team LIFF QR Code
app.post('/:id/qr-code/liff', jwtAuth, requireManagerOrAdmin(), requireIntId(), async (c) => {
  try {
    const teamId = getValidatedParam<number>(c, 'id');
    // Get team name
    const db = createDbClient(c.env.DB);
    const team = await db
      .select()
      .from(teams)
      .where(eq(teams.id, teamId))
      .get();

    if (!team) {
      return c.json({
        success: false,
        error: 'Team not found'
      }, HTTP_STATUS.NOT_FOUND);
    }

    // Generate or regenerate LIFF QR Code
    const result = await generateTeamQRCode(teamId, team.name, c.env);

    if (!result.success) {
      return c.json({
        success: false,
        error: result.error || 'Failed to generate LIFF QR code'
      }, HTTP_STATUS.INTERNAL_SERVER_ERROR);
    }

    return contractJson(c, teamContracts.generateLiffQR, {
      success: true,
      data: {
        id: result.qrCodeId,
        liffUrl: result.liffUrl,
        qrCodeUrl: await signLiffQrCodeUrl(c.env, result.qrCodeUrl || ''),
        scanCount: 0,
        isActive: true
      }
    } as ContractResponse<typeof teamContracts.generateLiffQR>);
  } catch (error) {
    return globalErrorHandler.handleError(c, error);
  }
});

export default app;
