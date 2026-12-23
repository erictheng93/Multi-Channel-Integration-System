// Reports 主要處理器
// Main reports request handlers with comprehensive reporting operations

import { Hono } from 'hono';
import { createContextLogger } from '@/utils/logger'

const log = createContextLogger('ReportsMain')

import type { Bindings } from '@/types';
import { ReportsService } from '@modules/reports/services/reports-service';
import {
  REPORT_TYPE_CONFIG,
  ReportGenerationParams,
  ReportViewer,
  BatchReportOperation,
  ReportTimeRange,
  isReportTimeRange
} from '@modules/reports/types/report-types';
import { HTTP_STATUS } from '@/constants/http-status';
import { globalErrorHandler } from '@/core/error-handler';

// 中間件導入
import {
  checkReportsAccess,
  checkReportsViewPermission,
  checkReportsGeneratePermission,
  checkReportsDownloadPermission,
  checkReportsDeletePermission,
  checkReportsStatsPermission,
  checkReportsBatchPermission,
  checkSpecialReportTypePermission,
  validateRequestSize,
  validateRateLimit,
  validateReportId,
  validateReportGenerationParams,
  validateReportListQuery,
  validateBatchReportOperation,
  logReportsOperation
} from '../middleware/index';
import { nowISO } from '@/utils/timestamp'
import { reportContracts } from '@shared/api-contracts';
import { contractJson } from '@/utils/api-contract-response';

/** Visibility context for list/details: admins see everything, others own + own-team reports. */
function viewerFromPayload(payload: { userId: number | string; role: 'admin' | 'agent'; allowedTeamIds?: number[] }): ReportViewer {
  return {
    userId: String(payload.userId),
    role: payload.role,
    teamIds: payload.allowedTeamIds ?? []
  };
}

/**
 * Limit a report to the viewer's teams, and an agent filter to the viewer: filtering by a colleague would
 * give their individual numbers, which only admins may see (ADMIN_ONLY_REPORT_TYPES). Returns null when nothing is left: an empty team filter means
 * "every team" to the generator, so it must never be passed on for an agent.
 */
export function scopeReportToTeams(params: ReportGenerationParams, viewer: ReportViewer): ReportGenerationParams | null {
  if (viewer.role === 'admin') return params;
  const requested = params.filters?.teamIds?.map(Number);
  const teamIds = requested?.length ? viewer.teamIds.filter((id) => requested.includes(id)) : viewer.teamIds;
  if (teamIds.length === 0) return null;
  const agentIds = params.filters?.agentIds?.length ? [viewer.userId] : undefined;
  return { ...params, filters: { ...params.filters, teamIds: teamIds.map(String), agentIds } };
}

// 創建報告路由實例
const reportsHandler = new Hono<{ Bindings: Bindings }>();

// ======================== 報告生成與管理 ========================

/**
 * 生成報告
 * POST /api/reports
 */
reportsHandler.post(
  '/',
  validateRequestSize,
  checkReportsAccess,
  validateRateLimit,
  validateReportGenerationParams,
  checkReportsGeneratePermission,
  checkSpecialReportTypePermission,
  logReportsOperation,
  async (c) => {
    try {
      const payload = c.get('jwtPayload');
      const reportParams = scopeReportToTeams(c.get('reportParams') as unknown as ReportGenerationParams, viewerFromPayload(payload));
      if (!reportParams) {
        return c.json({ success: false, error: '您尚未加入可產生報表的團隊', timestamp: nowISO() }, HTTP_STATUS.FORBIDDEN);
      }
      const reportsService = new ReportsService(c.env);

      const report = await reportsService.generateReport(reportParams, String(payload.userId));

      return contractJson(c, reportContracts.generate, {
        success: true,
        data: report,
        message: 'Report generation started successfully',
        estimatedTime: `${REPORT_TYPE_CONFIG[reportParams.type]?.estimatedGenerationTime || 60} seconds`,
        timestamp: nowISO()
      }, HTTP_STATUS.CREATED);
    } catch (error) {
      return globalErrorHandler.handleError(c, error);
    }
  }
);

/**
 * 獲取報告列表
 * GET /api/reports
 */
reportsHandler.get(
  '/',
  validateReportListQuery,
  checkReportsAccess,
  checkReportsViewPermission,
  async (c) => {
    try {
      const query = c.get('reportQuery');
      const reportsService = new ReportsService(c.env);

      const result = await reportsService.listReports(query, viewerFromPayload(c.get('jwtPayload')));

      return contractJson(c, reportContracts.list, {
        success: true,
        data: result,
        timestamp: nowISO()
      });
    } catch (error) {
      return globalErrorHandler.handleError(c, error);
    }
  }
);

/**
 * 下載報告
 * GET /api/reports/:id/download
 */
reportsHandler.get(
  '/:id/download',
  validateReportId,
  checkReportsAccess,
  validateRateLimit,
  checkReportsDownloadPermission,
  logReportsOperation,
  async (c) => {
    try {
      const reportId = c.get('reportId');
      const payload = c.get('jwtPayload');
      const reportsService = new ReportsService(c.env);

      const downloadInfo = await reportsService.downloadReport(String(reportId), String(payload.userId));

      if (!downloadInfo) {
        return c.json({
          success: false,
          error: 'Report not found or not ready for download',
          timestamp: nowISO()
        }, HTTP_STATUS.NOT_FOUND);
      }

      const headers = new Headers({
        'Content-Type': downloadInfo.contentType,
        'Content-Disposition': `attachment; filename="${downloadInfo.filename}"`,
        'Cache-Control': 'private, max-age=60',
        'X-Content-Type-Options': 'nosniff'
      });
      if (downloadInfo.fileSize !== undefined) {
        headers.set('Content-Length', downloadInfo.fileSize.toString());
      }

      return new Response(downloadInfo.body, {
        status: HTTP_STATUS.OK,
        headers
      });
    } catch (error) {
      return globalErrorHandler.handleError(c, error);
    }
  }
);

/**
 * 刪除報告
 * DELETE /api/reports/:id
 */
reportsHandler.delete(
  '/:id',
  validateReportId,
  checkReportsAccess,
  validateRateLimit,
  checkReportsDeletePermission,
  logReportsOperation,
  async (c) => {
    try {
      const reportId = c.get('reportId');
      const payload = c.get('jwtPayload');
      const reportsService = new ReportsService(c.env);

      const success = await reportsService.deleteReport(String(reportId), String(payload.userId));

      if (!success) {
        return contractJson(c, reportContracts.delete, {
          success: false,
          error: 'Report not found or could not be deleted',
          timestamp: nowISO()
        }, HTTP_STATUS.NOT_FOUND);
      }

      return contractJson(c, reportContracts.delete, {
        success: true,
        message: 'Report deleted successfully',
        timestamp: nowISO()
      });
    } catch (error) {
      return globalErrorHandler.handleError(c, error);
    }
  }
);

// ======================== 統計分析 ========================

/**
 * 獲取報告統計
 * GET /api/reports/stats
 */
reportsHandler.get(
  '/stats',
  checkReportsAccess,
  checkReportsStatsPermission,
  async (c) => {
    try {
      const requestedTimeRange = c.req.query('timeRange');
      const timeRange: ReportTimeRange = isReportTimeRange(requestedTimeRange)
        ? requestedTimeRange
        : 'last_30_days';
      const reportsService = new ReportsService(c.env);

      const stats = await reportsService.getReportStatistics(timeRange);

      return contractJson(c, reportContracts.stats, {
        success: true,
        data: stats,
        timestamp: nowISO()
      });
    } catch (error) {
      return globalErrorHandler.handleError(c, error);
    }
  }
);

// ======================== 批量操作 ========================

/**
 * 執行批量報告操作
 * POST /api/reports/batch
 */
reportsHandler.post(
  '/batch',
  validateRequestSize,
  checkReportsAccess,
  validateRateLimit,
  validateBatchReportOperation,
  checkReportsBatchPermission,
  logReportsOperation,
  async (c) => {
    try {
      const batchOperation = c.get('batchOperation');
      const payload = c.get('jwtPayload');
      const reportsService = new ReportsService(c.env);

      const result = await reportsService.batchOperation(batchOperation as unknown as BatchReportOperation, String(payload.userId));

      return contractJson(c, reportContracts.batch, {
        success: true,
        data: result,
        message: `Batch operation ${batchOperation.action} completed`,
        timestamp: nowISO()
      });
    } catch (error) {
      return globalErrorHandler.handleError(c, error);
    }
  }
);

/**
 * 獲取單個報告詳情
 * GET /api/reports/:id
 *
 * MUST stay below every single-segment literal GET route in this file
 * (`/stats`, `/scheduled`). In Hono, registration order is matching priority, so
 * when this sat above them `GET /api/reports/stats` matched here with
 * id="stats" and `validateReportId` answered 400 "Invalid report ID format" -
 * both endpoints were dead in production. `bun run check:routes` now fails on
 * this shape; do not move this back up.
 */
reportsHandler.get(
  '/:id',
  validateReportId,
  checkReportsAccess,
  checkReportsViewPermission,
  async (c) => {
    try {
      const reportId = c.get('reportId');
      const reportsService = new ReportsService(c.env);

      const report = await reportsService.getReportDetails(
        String(reportId),
        viewerFromPayload(c.get('jwtPayload'))
      );

      if (!report) {
        return contractJson(c, reportContracts.details, {
          success: false,
          error: 'Report not found',
          timestamp: nowISO()
        }, HTTP_STATUS.NOT_FOUND);
      }

      return contractJson(c, reportContracts.details, {
        success: true,
        data: report,
        timestamp: nowISO()
      });
    } catch (error) {
      return globalErrorHandler.handleError(c, error);
    }
  }
);

// ======================== 錯誤處理 ========================

// 全域錯誤處理
reportsHandler.onError((err, c) => {
  log.error('Reports handler error', {}, err as Error);
  return c.json({
    success: false,
    error: 'Internal server error in reports module',
    timestamp: nowISO()
  }, HTTP_STATUS.INTERNAL_SERVER_ERROR);
});

// 404 處理
reportsHandler.notFound((c) => {
  return c.json({
    success: false,
    error: 'Reports endpoint not found',
    availableEndpoints: [
      'POST /',
      'GET /',
      'GET /:id',
      'GET /:id/download',
      'DELETE /:id',
      'GET /stats',
      'POST /batch'
    ],
    timestamp: nowISO()
  }, HTTP_STATUS.NOT_FOUND);
});

export default reportsHandler;
