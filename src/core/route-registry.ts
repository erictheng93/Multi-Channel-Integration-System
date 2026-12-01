// 統一路由註冊系統 - 減少維護負擔的核心架構
import type { Hono } from 'hono';
import type { Bindings } from '../types';
import { nowISO } from '@/utils/timestamp'

export type RouteHandler = unknown;

// 路由模組定義
export interface RouteModule {
  name: string;
  path: string;
  handler: RouteHandler;
  description: string;
  version: string;
  enabled: boolean;
  dependencies?: string[];
  healthCheck?: string;
}

// 路由組定義
export interface RouteGroup {
  name: string;
  prefix: string;
  modules: RouteModule[];
  middleware?: unknown[];
  description: string;
}

// 統一路由註冊器
export class RouteRegistry {
  private groups: Map<string, RouteGroup> = new Map();
  private registeredRoutes: Map<string, RouteModule> = new Map();
  private app: Hono<{ Bindings: Bindings }>;

  constructor(app: Hono<{ Bindings: Bindings }>) {
    this.app = app;
  }

  /**
   * 註冊路由組
   */
  registerGroup(group: RouteGroup): void {
    console.log(` Registering route group: ${group.name}`);

    this.groups.set(group.name, group);

    // 註冊組中的所有模組
    for (const module of group.modules) {
      if (module.enabled) {
        this.registerModule(group, module);
      } else {
        console.log(` Skipping disabled module: ${module.name}`);
      }
    }
  }

  /**
   * 註冊單一路由模組
   */
  private registerModule(group: RouteGroup, module: RouteModule): void {
    const fullPath = `${group.prefix}${module.path}`;

    try {
      // 檢查依賴
      if (module.dependencies) {
        for (const dep of module.dependencies) {
          if (!this.registeredRoutes.has(dep)) {
            console.warn(` Dependency '${dep}' not found for module '${module.name}'`);
          }
        }
      }

      // 註冊路由
      this.app.route(fullPath, module.handler as Hono);

      // 記錄註冊狀態
      this.registeredRoutes.set(module.name, module);

      console.log(` Registered: ${module.name} -> ${fullPath}`);

      // 註冊健康檢查端點（如果提供）
      if (module.healthCheck) {
        this.app.get(`${fullPath}${module.healthCheck}`, (c) => {
          return c.json({
            module: module.name,
            status: 'healthy',
            version: module.version,
            timestamp: nowISO()
          });
        });
      }

    } catch (error) {
      console.error(` Failed to register ${module.name}:`, error);
      throw new Error(`Route registration failed: ${module.name}`);
    }
  }

  /**
   * 獲取所有已註冊的路由
   */
  getRegisteredRoutes(): RouteModule[] {
    return Array.from(this.registeredRoutes.values());
  }

  /**
   * 獲取路由組
   */
  getGroups(): RouteGroup[] {
    return Array.from(this.groups.values());
  }

  /**
   * 動態啟用/禁用路由模組
   */
  toggleModule(moduleName: string, enabled: boolean): boolean {
    const module = this.registeredRoutes.get(moduleName);
    if (!module) {
      return false;
    }

    module.enabled = enabled;
    console.log(` Module ${moduleName} ${enabled ? 'enabled' : 'disabled'}`);
    return true;
  }

  /**
   * 獲取統計信息
   */
  getStats() {
    const totalModules = Array.from(this.groups.values()).reduce((sum, group) => sum + group.modules.length, 0);
    const enabledModules = Array.from(this.registeredRoutes.values()).filter(r => r.enabled).length;

    return {
      groups: this.groups.size,
      totalModules,
      registeredModules: this.registeredRoutes.size,
      enabledModules,
      disabledModules: totalModules - enabledModules,
      healthyModules: enabledModules, // 簡化：假設所有啟用的模組都健康
      registrationRate: Math.round((this.registeredRoutes.size / totalModules) * 100),
      enabledRate: Math.round((enabledModules / totalModules) * 100)
    };
  }
}

// 創建路由模組的輔助函數
export function createRouteModule(config: {
  name: string;
  path: string;
  handler: RouteHandler;
  description: string;
  version?: string;
  enabled?: boolean;
  dependencies?: string[];
  healthCheck?: string;
}): RouteModule {
  return {
    version: '1.0.0',
    enabled: true,
    healthCheck: '/health',
    ...config
  };
}

// 創建路由組的輔助函數
export function createRouteGroup(config: {
  name: string;
  prefix: string;
  modules: RouteModule[];
  description: string;
  middleware?: unknown[];
}): RouteGroup {
  return {
    middleware: [],
    ...config
  };
}
