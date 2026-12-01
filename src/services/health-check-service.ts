// 統一健康檢查服務
import type {
  SystemHealth,
  HealthCheckResult,
  ComponentHealth,
  HealthChecker,
} from '../types/health-check';
import { nowISO, nowMs } from '@/utils/timestamp'

export class HealthCheckService {
  private checkers: Map<string, HealthChecker> = new Map();
  private results: Map<string, HealthCheckResult> = new Map();
  private static readonly FRESH_MS = 30_000;
  private lastRunAt = 0;
  private intervals: Map<string, ReturnType<typeof setInterval>> = new Map();

  private latestChecks = new Map<string, symbol>()

  /**
   * 註冊健康檢查器
   */
  registerChecker(checker: HealthChecker): void {
    this.stopPeriodicCheck(checker.name)
    this.latestChecks.delete(checker.name)
    this.results.delete(checker.name)
    this.checkers.set(checker.name, checker);
    this.startPeriodicCheck(checker);
  }

  /**
   * 執行單一檢查
   */
  async runCheck(checkerName: string): Promise<HealthCheckResult> {
    const checker = this.checkers.get(checkerName);
    if (!checker) {
      throw new Error(`Health checker '${checkerName}' not found`);
    }

    const check = Symbol()
    this.latestChecks.set(checkerName, check)
    const startTime = nowMs()
    let result: HealthCheckResult
    try {
      result = await this.executeWithTimeout(
        checker.check(),
        checker.getConfig().timeout
      );

      result.responseTime = Date.now() - startTime;
      result.timestamp = nowISO();
    } catch (error) {
      result = {
        status: 'critical',
        message: `Health check failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        timestamp: nowISO(),
        responseTime: Date.now() - startTime
      };
    }
    if (this.latestChecks.get(checkerName) === check) this.results.set(checkerName, result)
    return result
  }

  /**
   * 執行所有檢查
   */
  async runAllChecks(): Promise<SystemHealth> {
    const startedAt = nowMs()
    const results = await Promise.all(Array.from(this.checkers.keys(), async name =>
      [name, await this.runCheck(name)] as const
    ))
    this.lastRunAt = Math.max(this.lastRunAt, startedAt)
    return this.buildSystemHealth(new Map(results))
  }

  /**
   * 獲取系統健康狀態
   */
  async getSystemHealth(): Promise<SystemHealth> {
    // Serve cached results only while fresh; otherwise measure again (no timers run in a Worker
    // between requests, so stale results would never refresh on their own).
    if (this.results.size > 0 && this.results.size === this.checkers.size && nowMs() - this.lastRunAt < HealthCheckService.FRESH_MS) {
      return this.buildSystemHealth(this.results)
    }

    // 否則執行所有檢查
    return this.runAllChecks();
  }

  /**
   * 啟動週期性檢查
   */
  private startPeriodicCheck(checker: HealthChecker): void {
    const config = checker.getConfig();
    if (!config.enabled) return;

    const intervalId = setInterval(() => {
      this.runCheck(checker.name).catch(error => {
        console.error(`Periodic health check failed for ${checker.name}:`, error);
      });
    }, config.interval * 1000);

    this.intervals.set(checker.name, intervalId);
  }

  /**
   * 停止週期性檢查
   */
  private stopPeriodicCheck(checkerName: string): void {
    const intervalId = this.intervals.get(checkerName);
    if (intervalId) {
      clearInterval(intervalId);
      this.intervals.delete(checkerName);
    }
  }

  /**
   * 帶超時的執行
   */
  private async executeWithTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number
  ): Promise<T> {
    let timer!: ReturnType<typeof setTimeout>
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs)
    });

    try {
      return await Promise.race([promise, timeoutPromise])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 建構系統健康狀態
   */
  private buildSystemHealth(results: Map<string, HealthCheckResult>): SystemHealth {
    const overallStatus = this.calculateOverallStatusFromResults(Array.from(results.values()))
    return {
      overall: {
        status: overallStatus,
        message: this.getOverallMessage(overallStatus),
        timestamp: nowISO()
      },
      components: this.buildComponentsHealth(results),
      infrastructure: this.buildInfrastructureHealth(results),
      performance: this.buildPerformanceMetrics(results)
    }
  }

  /**
   * 從結果計算整體狀態
   */
  private calculateOverallStatusFromResults(
    results: HealthCheckResult[]
  ): 'healthy' | 'warning' | 'critical' | 'unknown' {
    const statuses = results.map(r => r.status);

    if (statuses.includes('critical')) return 'critical';
    if (statuses.includes('warning')) return 'warning';
    if (statuses.includes('unknown')) return 'unknown';
    return 'healthy';
  }

  /**
   * 建構組件健康狀態
   */
  private buildComponentsHealth(results: Map<string, HealthCheckResult>): ComponentHealth[] {
    return Array.from(this.checkers.entries()).map(([name, checker]) => {
      const result = results.get(name) || {
        status: 'unknown' as const,
        message: 'Not checked yet',
        timestamp: nowISO()
      };

      return {
        component: name,
        version: '1.0.0',
        status: result,
        lastCheck: result.timestamp,
        checkInterval: checker.getConfig().interval
      };
    });
  }

  /**
   * 建構基礎設施健康狀態
   */
  private buildInfrastructureHealth(results: Map<string, HealthCheckResult>) {
    return {
      database: results.get('database') || this.getUnknownResult('Database not checked'),
      cache: results.get('cache') || this.getUnknownResult('Cache not checked'),
      ...(this.checkers.has('r2') ? { r2: results.get('r2') || this.getUnknownResult('R2 not checked') } : {}),
      ...(this.checkers.has('durable_object')
        ? { durableObject: results.get('durable_object') || this.getUnknownResult('Durable Object not checked') }
        : {}),
      ...(this.checkers.has('queue') ? { queue: results.get('queue') || this.getUnknownResult('Queue not checked') } : {})
    };
  }

  /**
   * 建構效能指標
   */
  private buildPerformanceMetrics(measurements: Map<string, HealthCheckResult>): SystemHealth['performance'] {
    const results = Array.from(measurements.values());
    const responseTimes = results
      .filter(r => r.responseTime !== undefined)
      .map(r => r.responseTime!);

    // Report only what was measured; unknown metrics are omitted rather than faked as 0.
    const performance: SystemHealth['performance'] = {};
    if (responseTimes.length > 0) {
      performance.apiResponseTime = Math.round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length);
    }
    const dbTime = measurements.get('database')?.responseTime;
    if (dbTime !== undefined) performance.databaseQueryTime = dbTime;
    return performance;
  }

  /**
   * 獲取未知狀態結果
   */
  private getUnknownResult(message: string): HealthCheckResult {
    return {
      status: 'unknown',
      message,
      timestamp: nowISO()
    };
  }

  /**
   * 獲取整體狀態訊息
   */
  private getOverallMessage(status: string): string {
    switch (status) {
      case 'healthy': return 'All systems operational';
      case 'warning': return 'Some components need attention';
      case 'critical': return 'Critical issues detected';
      default: return 'System status unknown';
    }
  }

  /**
   * 清理資源
   */
  destroy(): void {
    // 停止所有週期性檢查
    this.intervals.forEach((_intervalId, checkerName) => {
      this.stopPeriodicCheck(checkerName);
    });

    // 清理資料
    this.latestChecks.clear()
    this.checkers.clear();
    this.results.clear();
    this.intervals.clear();
  }
}

// 單例模式
export const healthCheckService = new HealthCheckService();
