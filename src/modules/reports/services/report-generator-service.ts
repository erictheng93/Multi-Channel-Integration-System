// Report Generator Service
// Handles report data generation, querying, formatting and serialization

import { mapReportRow } from './report-mapper';
import { reportDateRange } from './report-range';
import { escapeCsvField } from '@/utils/csv';
import type { Bindings } from '@/types';
import type { drizzle } from 'drizzle-orm/d1';
import { createContextLogger } from '@/utils/logger'

const log = createContextLogger('ReportGenerator')

import type {
  ReportBase,
  ReportGenerationParams,
  ReportFormat,
  ReportStatus,
  ReportTimeRange,
  ReportFilters,
  ConversationSummaryReportData,
  AgentPerformanceReportData
} from '../types/report-types';

import {
  ReportGenerationError,
  InvalidReportParamsError,
  ReportAccessDeniedError,
  ReportNotFoundError,
  DEFAULT_REPORT_CONFIG,
  isReportTimeRange
} from '../types/report-types';

import type { ReportUtils } from './report-utils';
import { nowISO, nowMs } from '@/utils/timestamp'

type DrizzleDb = ReturnType<typeof drizzle>;
type ReportInsert = typeof import('../../../db/schema').reports.$inferInsert;

export interface ReportDownloadContent {
  body: BodyInit;
  contentType: string;
  filename: string;
  fileSize?: number;
  url: string;
}

interface FormattedReportData {
  reportInfo: {
    title: string;
    type: ReportGenerationParams['type'];
    generatedAt: string;
    parameters: {
      timeRange?: ReportTimeRange;
      filters?: ReportGenerationParams['filters'];
    };
  };
  data: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Handles all report generation, data querying, and formatting
 */
export class ReportGeneratorService {
  private db: D1Database;
  private bucket: R2Bucket;
  constructor(env: Bindings) {
    this.db = env.DB;
    this.bucket = env.R2_BUCKET;
  }

  /**
   * Generate a report (full pipeline: validate → query → format → save)
   */
  async generateReport(
    params: ReportGenerationParams,
    userId: string,
    utils: ReportUtils
  ): Promise<ReportBase> {
    const startTime = nowMs();

    try {
      // Validate params via utils
      const validation = await utils.validateReportParams(params);
      if (!validation.valid) {
        throw new InvalidReportParamsError(`Invalid parameters: ${validation.errors.join(', ')}`);
      }

      await utils.checkReportPermission(params.type, userId, 'generate');
      await utils.checkConcurrentGenerations(userId);

      const reportId = crypto.randomUUID();
      const now = nowISO();
      const expiresAt = new Date(Date.now() + DEFAULT_REPORT_CONFIG.reportExpiryDays * 24 * 60 * 60 * 1000).toISOString();

      const report: ReportBase = {
        id: reportId,
        title: params.title,
        description: params.description,
        type: params.type,
        format: params.format,
        status: 'pending',
        createdBy: userId,
        createdAt: now,
        expiresAt,
        metadata: {
          timeRange: params.timeRange,
          startDate: params.startDate,
          endDate: params.endDate,
          filters: params.filters,
          options: params.options
        }
      };

      await this.saveReport(report);

      try {
        await this.updateReportStatus(reportId, 'generating', now);

        const rawData = await this.queryReportData(params);
        const formattedReport = await this.formatReport(rawData, params);
        const reportContent = this.serializeReport(formattedReport, params.format);
        const fileSize = new TextEncoder().encode(reportContent).byteLength;
        const executionTime = Math.floor((Date.now() - startTime) / 1000);
        const downloadUrl = `/api/reports/${reportId}/download`;

        await this.storeReportFile(reportId, reportContent, params.format, {
          title: params.title,
          type: params.type,
          createdBy: userId,
          generatedAt: nowISO()
        });

        await this.updateReportCompletion(reportId, {
          status: 'completed',
          completedAt: nowISO(),
          fileSize,
          executionTime,
          downloadUrl
        });

        return (await this.getReportStatus(reportId))!;
      } catch (genError) {
        const errorMessage = genError instanceof Error ? genError.message : 'Unknown error';
        await this.updateReportStatus(reportId, 'failed', nowISO(), errorMessage);
        throw genError;
      }
    } catch (error) {
      log.error('Generate report error', {}, error as Error);
      if (error instanceof InvalidReportParamsError ||
          error instanceof ReportAccessDeniedError) {
        throw error;
      }
      throw new ReportGenerationError('Failed to generate report', error);
    }
  }

  /**
   * Get report status by ID
   */
  async getReportStatus(reportId: string): Promise<ReportBase | null> {
    try {
      const { drizzle } = await import('drizzle-orm/d1');
      const { reports } = await import('../../../db/schema');
      const { and, eq, isNull } = await import('drizzle-orm');

      const db = drizzle(this.db);
      // Soft-deleted reports are gone for every caller (details, download, delete, batch)
      const report = await db
        .select()
        .from(reports)
        .where(and(eq(reports.id, reportId), isNull(reports.deletedAt)))
        .get();

      return report ? mapReportRow(report) : null;
    } catch (error) {
      log.error('Get report status error', {}, error as Error);
      return null;
    }
  }

  /**
   * Download report
   */
  async downloadReport(
    reportId: string,
    userId: string,
    utils: ReportUtils
  ): Promise<ReportDownloadContent | null> {
    try {
      const report = await this.getReportStatus(reportId);
      if (!report) {
        throw new ReportNotFoundError(reportId);
      }

      await utils.checkDownloadPermission(report, userId);

      if (report.status !== 'completed' || !report.downloadUrl) {
        return null;
      }

      const objectKey = this.getReportObjectKey(report.id, report.format);
      const object = await this.bucket.get(objectKey);
      if (!object) {
        log.error('Report object missing from R2', { reportId, objectKey });
        return null;
      }

      await this.logDownload(reportId, userId);

      const filename = `${report.title.replace(/[^a-zA-Z0-9]/g, '_')}.${this.getReportExtension(report.format)}`;
      return {
        body: object.body,
        contentType: object.httpMetadata?.contentType || this.getReportContentType(report.format),
        filename,
        fileSize: object.size,
        url: report.downloadUrl
      };
    } catch (error) {
      log.error('Download report error', {}, error as Error);
      if (error instanceof ReportNotFoundError ||
          error instanceof ReportAccessDeniedError) {
        throw error;
      }
      return null;
    }
  }

  // =================== Private: DB Operations ===================

  private async saveReport(report: ReportBase): Promise<void> {
    const { drizzle } = await import('drizzle-orm/d1');
    const { reports } = await import('../../../db/schema');

    const db = drizzle(this.db);

    const metadata = report.metadata ?? {};
    const insertData: ReportInsert = {
      id: report.id,
      title: report.title,
      description: report.description ?? null,
      type: report.type,
      format: report.format,
      status: report.status,
      createdBy: report.createdBy,
      createdAt: report.createdAt,
      expiresAt: report.expiresAt ?? null,
      timeRange: isReportTimeRange(metadata.timeRange) ? metadata.timeRange : null,
      startDate: typeof metadata.startDate === 'string' ? metadata.startDate : null,
      endDate: typeof metadata.endDate === 'string' ? metadata.endDate : null,
      filters: isRecord(metadata.filters) ? JSON.stringify(metadata.filters) : null,
      options: isRecord(metadata.options) ? JSON.stringify(metadata.options) : null
    };

    await db.insert(reports).values(insertData);
  }

  private async updateReportStatus(
    reportId: string,
    status: ReportStatus,
    timestamp: string,
    errorMessage?: string
  ): Promise<void> {
    const { drizzle } = await import('drizzle-orm/d1');
    const { reports } = await import('../../../db/schema');
    const { eq } = await import('drizzle-orm');

    const db = drizzle(this.db);

    const updates: Partial<ReportInsert> = { status, updatedAt: timestamp };

    if (status === 'generating') {
      updates.generationStartedAt = timestamp;
    } else if (status === 'failed') {
      updates.failedAt = timestamp;
      updates.errorMessage = errorMessage || 'Unknown error';
    }

    await db.update(reports).set(updates).where(eq(reports.id, reportId));
  }

  private async updateReportCompletion(reportId: string, data: {
    status: 'completed';
    completedAt: string;
    fileSize: number;
    executionTime: number;
    downloadUrl: string;
  }): Promise<void> {
    const { drizzle } = await import('drizzle-orm/d1');
    const { reports } = await import('../../../db/schema');
    const { eq } = await import('drizzle-orm');

    const db = drizzle(this.db);

    await db.update(reports).set({
      status: data.status,
      completedAt: data.completedAt,
      fileSize: data.fileSize,
      executionTime: data.executionTime,
      downloadUrl: data.downloadUrl,
      updatedAt: data.completedAt
    }).where(eq(reports.id, reportId));
  }

  async logDownload(reportId: string, userId: string): Promise<void> {
    try {
      const { drizzle } = await import('drizzle-orm/d1');
      const { reportDownloadHistory } = await import('../../../db/schema');
      const { generateId } = await import('../../../utils/id-generator');

      const db = drizzle(this.db);
      const downloadId = generateId('download');
      const now = nowISO();

      await db.insert(reportDownloadHistory).values({
        id: downloadId,
        reportId,
        downloadedBy: userId,
        downloadedAt: now,
        ipAddress: null,
        userAgent: null
      });

      log.info(`Download logged: ${reportId} by ${userId}`);
    } catch (error) {
      log.error('Failed to log download', {}, error as Error);
    }
  }

  async deleteReportFile(downloadUrl: string): Promise<void> {
    const match = downloadUrl.match(/\/api\/reports\/([^/]+)\/download$/);
    if (!match?.[1]) {
      return;
    }

    await Promise.allSettled(
      (['json', 'csv'] as ReportFormat[]).map(format =>
        this.bucket.delete(this.getReportObjectKey(match[1], format))
      )
    );
  }

  // =================== Private: Data Querying ===================

  private async queryReportData(params: ReportGenerationParams) {
    const { drizzle } = await import('drizzle-orm/d1');

    const db = drizzle(this.db);
    const { startDate, endDate } = reportDateRange(nowMs(), params.timeRange, params.startDate, params.endDate);

    switch (params.type) {
      case 'conversation_summary':
        return await this.queryConversationSummary(db, startDate, endDate, params.filters);
      case 'agent_performance':
        return await this.queryAgentPerformance(db, startDate, endDate, params.filters);
      case 'message_statistics':
        return await this.queryMessageStatistics(db, startDate, endDate, params.filters);
      default:
        throw new Error(`Unsupported report type: ${params.type}`);
    }
  }

  // Only figures that are actually measured are returned; team, agent and platform filters apply
  // to every report type. The other ReportFilters fields are not implemented.

  private async queryConversationSummary(db: DrizzleDb, startDate: string, endDate: string, filters?: ReportFilters): Promise<ConversationSummaryReportData> {
    const { conversations, messages, customers } = await import('../../../db/schema');
    const { gte, lte, count, and, inArray } = await import('drizzle-orm');

    const conditions = [
      gte(conversations.createdAt, startDate),
      lte(conversations.createdAt, endDate)
    ];
    if (filters?.teamIds?.length) conditions.push(inArray(conversations.assignedTeamId, filters.teamIds.map(Number)));
    if (filters?.agentIds?.length) {
      conditions.push(inArray(conversations.id, db.select({ id: messages.conversationId }).from(messages)
        .where(and(inArray(messages.agentSenderId, filters.agentIds), await this.countableMessage()))));
    }
    if (filters?.platforms?.length) {
      conditions.push(inArray(conversations.customerId, db.select({ id: customers.id }).from(customers).where(inArray(customers.platform, filters.platforms))));
    }

    const conversationStats = await db
      .select({ total: count(), status: conversations.status })
      .from(conversations)
      .where(and(...conditions))
      .groupBy(conversations.status);

    return {
      period: { startDate, endDate },
      totalConversations: conversationStats.reduce((sum: number, s) => sum + s.total, 0),
      activeConversations: conversationStats.find((s) => s.status === 'active')?.total || 0,
      completedConversations: conversationStats.find((s) => s.status === 'closed')?.total || 0
    };
  }

  /**
   * Rows a report may count: never soft-deleted. An agent row is work only if it reached the customer
   * as a reply: not recalled, accepted by the platform, not a broadcast write-back (as in awaiting-rules).
   */
  private async countableMessage() {
    const { messages } = await import('../../../db/schema');
    const { sql } = await import('drizzle-orm');

    return sql`(${messages.deletedAt} IS NULL AND (${messages.senderType} <> 'agent' OR (
      COALESCE(${messages.isRecalled}, 0) = 0 AND COALESCE(${messages.isSent}, 1) = 1
      AND (${messages.metadata} IS NULL OR ${messages.metadata} NOT LIKE '%"broadcastId"%'))))`;
  }

  /** WHERE clause over messages shared by the agent and message reports. */
  private async messageConditions(db: DrizzleDb, startDate: string, endDate: string, filters?: ReportFilters) {
    const { messages, conversations, customers } = await import('../../../db/schema');
    const { gte, lte, eq, inArray } = await import('drizzle-orm');

    const conditions = [gte(messages.createdAt, startDate), lte(messages.createdAt, endDate), await this.countableMessage()];
    if (filters?.agentIds?.length) conditions.push(inArray(messages.agentSenderId, filters.agentIds));
    if (filters?.teamIds?.length) {
      conditions.push(inArray(messages.conversationId, db.select({ id: conversations.id }).from(conversations)
        .where(inArray(conversations.assignedTeamId, filters.teamIds.map(Number)))));
    }
    if (filters?.platforms?.length) {
      conditions.push(inArray(messages.conversationId, db.select({ id: conversations.id }).from(conversations)
        .innerJoin(customers, eq(customers.id, conversations.customerId))
        .where(inArray(customers.platform, filters.platforms))));
    }
    return conditions;
  }

  private async queryAgentPerformance(db: DrizzleDb, startDate: string, endDate: string, filters?: ReportFilters): Promise<AgentPerformanceReportData> {
    const { messages, agents } = await import('../../../db/schema');
    const { count, countDistinct, eq, and, isNotNull } = await import('drizzle-orm');

    const agentStats = await db
      .select({
        agentId: messages.agentSenderId,
        agentName: agents.displayName,
        conversationsHandled: countDistinct(messages.conversationId),
        messagesHandled: count()
      })
      .from(messages)
      .leftJoin(agents, eq(agents.id, messages.agentSenderId))
      .where(and(...await this.messageConditions(db, startDate, endDate, filters), isNotNull(messages.agentSenderId)))
      .groupBy(messages.agentSenderId);

    return {
      period: { startDate, endDate },
      totalAgents: agentStats.length,
      activeAgents: agentStats.length,
      agentMetrics: agentStats.map(stat => ({
        agentId: stat.agentId!,
        agentName: stat.agentName || 'Unknown',
        conversationsHandled: stat.conversationsHandled,
        messagesHandled: stat.messagesHandled
      }))
    };
  }

  private async queryMessageStatistics(db: DrizzleDb, startDate: string, endDate: string, filters?: ReportFilters) {
    const { messages } = await import('../../../db/schema');
    const { and, count } = await import('drizzle-orm');

    const messageStats = await db
      .select({
        total: count(),
        senderType: messages.senderType,
        messageType: messages.messageType
      })
      .from(messages)
      .where(and(...await this.messageConditions(db, startDate, endDate, filters)))
      .groupBy(messages.senderType, messages.messageType);

    return {
      period: { startDate, endDate },
      summary: {
        totalMessages: messageStats.reduce((sum: number, s) => sum + s.total, 0),
        customerMessages: messageStats.filter((s) => s.senderType === 'customer').reduce((sum: number, s) => sum + s.total, 0),
        agentMessages: messageStats.filter((s) => s.senderType === 'agent').reduce((sum: number, s) => sum + s.total, 0)
      },
      messagesByType: messageStats
    };
  }

  // =================== Private: Formatting ===================

  private async formatReport(data: unknown, params: ReportGenerationParams): Promise<FormattedReportData> {
    return {
      reportInfo: {
        title: params.title,
        type: params.type,
        generatedAt: nowISO(),
        parameters: { timeRange: params.timeRange, filters: params.filters }
      },
      data
    };
  }

  serializeReport(data: FormattedReportData, format: ReportFormat): string {
    switch (format) {
      case 'json':
        return JSON.stringify(data, null, 2);
      case 'csv':
        return this.convertToCSV(data);
      default:
        return JSON.stringify(data, null, 2);
    }
  }

  private async storeReportFile(
    reportId: string,
    content: string,
    format: ReportFormat,
    metadata: Record<string, string>
  ): Promise<void> {
    await this.bucket.put(this.getReportObjectKey(reportId, format), content, {
      httpMetadata: {
        contentType: this.getReportContentType(format),
        contentDisposition: `attachment; filename="${reportId}.${this.getReportExtension(format)}"`
      },
      customMetadata: metadata
    });
  }

  private getReportObjectKey(reportId: string, format: ReportFormat): string {
    return `reports/${reportId}.${this.getReportExtension(format)}`;
  }

  private getReportExtension(format: ReportFormat): string {
    return format === 'excel' ? 'csv' : format;
  }

  private getReportContentType(format: ReportFormat): string {
    switch (format) {
      case 'json':
        return 'application/json; charset=utf-8';
      case 'csv':
      case 'excel':
        return 'text/csv; charset=utf-8';
      case 'html':
        return 'text/html; charset=utf-8';
      case 'pdf':
        return 'application/pdf';
      default:
        return 'application/octet-stream';
    }
  }

  /** Scalar figures go in the Summary section; every list becomes its own table. */
  private convertToCSV(data: FormattedReportData): string {
    const row = (values: unknown[]) => values.map(escapeCsvField).join(',');
    const lines = [
      `Report,${escapeCsvField(data.reportInfo.title)}`,
      `Generated,${escapeCsvField(data.reportInfo.generatedAt)}`,
      '',
      'Summary'
    ];
    const tables: string[] = [];

    for (const [key, value] of Object.entries(isRecord(data.data) ? data.data : {})) {
      if (Array.isArray(value)) {
        const items = value.filter(isRecord);
        if (items.length === 0) continue;
        const headers = Object.keys(items[0]!);
        tables.push('', key, row(headers), ...items.map(item => row(headers.map(header => item[header]))));
      } else if (isRecord(value)) {
        // period and summary; empty maps add nothing
        lines.push(...Object.entries(value).map(entry => row(entry)));
      } else {
        lines.push(row([key, value]));
      }
    }

    // The BOM makes Excel read the file as UTF-8 (Chinese titles and agent names)
    return `\uFEFF${[...lines, ...tables].join('\n')}`;
  }
}
