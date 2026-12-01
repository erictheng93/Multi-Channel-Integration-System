// Messaging Module - Modular Entry Point
// 訊息模組 - 模組化入口
//
// This file serves as the orchestrator for all messaging sub-routes.
// The original messaging-main.ts (2003 lines) has been fully modularized.
//
// Route Modules:
// - routes/export.ts - Message export functionality (JSON/CSV)

import { Hono } from 'hono';
import type { Bindings } from '@/types';

// Import modular routes
import exportRoutes from './routes/export';

const messagingModule = new Hono<{ Bindings: Bindings }>();

// ======================== Route Mounting Order ========================

// Static export routes
messagingModule.route('/', exportRoutes);

// ======================== Module Exports ========================

export default messagingModule;

// Re-export individual route modules for selective importing
export {
  exportRoutes
};

// Module metadata
export const MESSAGING_MODULE_INFO = {
  name: 'messaging',
  version: '2.1.0',
  status: 'fully-modularized',
  routes: [
    { path: '/export', method: 'GET', module: 'export' }
  ],
  originalFile: 'messaging-main.ts',
  originalLines: 2003,
  modularizedDate: '2025-01-29'
};
