// 報表系統 API 客戶端
// Reports API client with comprehensive types and error handling

import type {
  ReportType,
  ReportFormat,
  ReportTimeRange,
  ReportGenerationParams,
  ReportBase,
  ReportDetails,
  ReportListQuery,
  ReportListResponse,
  ReportStatistics,
  BatchReportOperation,
  BatchOperationResult,
  // ScheduledReportExecution
} from '@/types/reports';

import { ADMIN_ONLY_REPORT_TYPES, reportContracts } from '@shared/api-contracts'
import { callApiContract } from './contract-client'

/** apiClient resolves failures as { success: false }; report callers expect them to throw. */
function assertOk(response: { success: boolean; error?: string; status?: number }): void {
  if (response.success) { return; }
  throw new Error(response.status === 404 ? '找不到這份報表' : response.error || '請求失敗');
}

/**
 * 報表 API 客戶端類
 */
export class ReportsAPI {
  /**
   * 生成報表
   */
  static async generateReport(params: ReportGenerationParams): Promise<ReportBase> {
    const response = await callApiContract(reportContracts.generate, {}, params);
    assertOk(response);
    return response.data as ReportBase;
  }

  /**
   * 獲取報表列表
   */
  static async listReports(query: ReportListQuery = {}): Promise<ReportListResponse> {
    const response = await callApiContract(reportContracts.list, query);
    return response.data as ReportListResponse;
  }

  /**
   * 獲取單個報表詳情
   */
  static async getReportDetails(reportId: string): Promise<ReportDetails> {
    const response = await callApiContract(reportContracts.details, { reportId });
    assertOk(response);
    return response.data as ReportDetails;
  }

  /**
   * 獲取報表狀態
   */
  static async getReportStatus(reportId: string): Promise<ReportBase> {
    return this.getReportDetails(reportId);
  }

  /**
   * 下載報表
   */
  static async downloadReport(reportId: string): Promise<{ blob: Blob; filename: string; contentType: string }> {
    return callApiContract(reportContracts.download, { reportId });
  }

  /**
   * 讀取 JSON 報表內容供預覽使用
   */
  static async getReportJsonContent(reportId: string): Promise<Record<string, unknown>> {
    const download = await this.downloadReport(reportId);
    if (!download.contentType.includes('application/json')) {
      throw new Error('Report content is not JSON');
    }

    return JSON.parse(await download.blob.text()) as Record<string, unknown>;
  }

  /**
   * 刪除報表
   */
  static async deleteReport(reportId: string): Promise<{ success: boolean; message: string }> {
    const response = await callApiContract(reportContracts.delete, { reportId });
    assertOk(response);
    return {
      success: response.success,
      message: response.message || 'Report deleted successfully'
    };
  }

  /**
   * 獲取報表統計
   */
  static async getReportStatistics(timeRange: ReportTimeRange = 'last_30_days'): Promise<ReportStatistics> {
    const response = await callApiContract(reportContracts.stats, { timeRange });
    return response.data as ReportStatistics;
  }

  /**
   * 批量操作
   */
  static async batchOperation(operation: BatchReportOperation): Promise<BatchOperationResult> {
    const response = await callApiContract(reportContracts.batch, {}, operation);
    return response.data as BatchOperationResult;
  }

  // ====================== 輔助方法 ======================

  /**
   * 獲取可用的報表類型
   */
  static getAvailableReportTypes(): Array<{ value: ReportType; label: string; description: string }> {
    return [
      // Phase 1: 基礎報表
      { value: 'conversation_summary', label: '對話摘要報告', description: '對話統計和摘要分析' },
      { value: 'agent_performance', label: '客服績效報告', description: '客服人員績效評估' },
      { value: 'message_statistics', label: '訊息統計報告', description: '訊息數量和類型統計' }
    ];
  }

  /**
   * 獲取可用的報表格式
   */
  static getAvailableFormats(): Array<{ value: ReportFormat; label: string; icon: string }> {
    return [
      { value: 'json', label: 'JSON 資料', icon: '' },
      { value: 'csv', label: 'CSV 試算表', icon: '' }
    ];
  }

  /**
   * Types and formats the backend can actually generate (single source for pickers and quick actions).
   */
  static getGeneratableOptions(isAdmin: boolean): {
    types: Array<{ value: ReportType; label: string; description: string }>
    formats: Array<{ value: ReportFormat; label: string; icon: string }>
  } {
    return {
      types: ReportsAPI.getAvailableReportTypes().filter(type => isAdmin || !ADMIN_ONLY_REPORT_TYPES.includes(type.value)),
      formats: ReportsAPI.getAvailableFormats()
    };
  }

  /**
   * 獲取時間範圍選項
   */
  static getTimeRangeOptions(): Array<{ value: ReportTimeRange; label: string }> {
    return [
      { value: 'last_24_hours', label: '過去24小時' },
      { value: 'last_7_days', label: '過去7天' },
      { value: 'last_30_days', label: '過去30天' },
      { value: 'last_90_days', label: '過去90天' },
      { value: 'current_month', label: '本月' },
      { value: 'last_month', label: '上月' },
      { value: 'current_quarter', label: '本季' },
      { value: 'last_quarter', label: '上季' },
      { value: 'current_year', label: '今年' },
      { value: 'last_year', label: '去年' },
      { value: 'custom', label: '自定義範圍' }
    ];
  }

  /**
   * 格式化報表狀態
   */
  static formatReportStatus(status: string): { label: string; color: string; icon: string } {
    const statusMap = {
      'pending': { label: '待處理', color: 'orange', icon: '' },
      'generating': { label: '生成中', color: 'blue', icon: '' },
      'completed': { label: '已完成', color: 'green', icon: '' },
      'failed': { label: '失敗', color: 'red', icon: '' },
      'expired': { label: '已過期', color: 'gray', icon: '' }
    };
    return statusMap[status as keyof typeof statusMap] || { label: status, color: 'gray', icon: '' };
  }

  /**
   * 計算檔案大小顯示
   */
  static formatFileSize(bytes: number): string {
    if (bytes === 0) {return '0 B';}
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))  } ${  sizes[i]}`;
  }

  /**
   * 格式化報表類型顯示
   */
  static formatReportType(type: ReportType): string {
    const typeInfo = this.getAvailableReportTypes().find(t => t.value === type);
    return typeInfo?.label || type;
  }
}

// 匯出預設實例
export default ReportsAPI;
