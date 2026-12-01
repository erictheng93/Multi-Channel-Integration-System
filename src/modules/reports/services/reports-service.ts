// Reports Service — Facade
// Delegates to focused sub-services for generation, management, scheduling, and utilities

import type { Bindings } from '@/types';
import type {
  ReportBase,
  ReportDetails,
  ReportGenerationParams,
  ReportListQuery,
  ReportViewer,
  ReportListResponse,
  ReportStatistics,
  ReportTimeRange,
  BatchReportOperation,
  BatchOperationResult,
  ReportsServiceInterface
} from '../types/report-types';

import { ReportGeneratorService, type ReportDownloadContent } from './report-generator-service';
import { ReportManagerService } from './report-manager-service';
import { ReportUtils } from './report-utils';

/**
 * Reports Service Facade
 * Implements ReportsServiceInterface by delegating to focused sub-services.
 * Each sub-service handles a single responsibility:
 * - ReportGeneratorService: report generation pipeline, data queries, formatting
 * - ReportManagerService: CRUD, listing, statistics, batch operations
 * - ReportUtils: validation, permission checks
 */
export class ReportsService implements ReportsServiceInterface {
  private generator: ReportGeneratorService;
  private manager: ReportManagerService;
  private utils: ReportUtils;

  constructor(env: Bindings) {
    this.generator = new ReportGeneratorService(env);
    this.manager = new ReportManagerService(env);
    this.utils = new ReportUtils(env.DB);
  }

  // ======================== Report Generation ========================

  async generateReport(params: ReportGenerationParams, userId: string): Promise<ReportBase> {
    return this.generator.generateReport(params, userId, this.utils);
  }

  async getReportStatus(reportId: string): Promise<ReportBase | null> {
    return this.generator.getReportStatus(reportId);
  }

  async downloadReport(reportId: string, userId: string): Promise<ReportDownloadContent | null> {
    return this.generator.downloadReport(reportId, userId, this.utils);
  }

  // ======================== Report Management ========================

  async listReports(query: ReportListQuery, viewer?: ReportViewer): Promise<ReportListResponse> {
    return this.manager.listReports(query, viewer);
  }

  async getReportDetails(reportId: string, viewer?: ReportViewer): Promise<ReportDetails | null> {
    return this.manager.getReportDetails(reportId, this.generator, viewer);
  }

  async deleteReport(reportId: string, userId: string): Promise<boolean> {
    return this.manager.deleteReport(reportId, userId, this.generator, this.utils);
  }

  // ======================== Statistics ========================

  async getReportStatistics(timeRange: ReportTimeRange = 'last_30_days'): Promise<ReportStatistics> {
    return this.manager.getReportStatistics(timeRange);
  }

  // ======================== Batch Operations ========================

  async batchOperation(operation: BatchReportOperation, userId: string): Promise<BatchOperationResult> {
    return this.manager.batchOperation(operation, userId, this.generator, this.utils);
  }

  // ======================== Utility Methods ========================

  async validateReportParams(params: ReportGenerationParams): Promise<{ valid: boolean; errors: string[] }> {
    return this.utils.validateReportParams(params);
  }
}
