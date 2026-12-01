// System settings and management routes — extracted from src/index.ts
// Fine-grained system administration endpoints

import { Hono } from 'hono';
import type { Bindings } from '../types';
import { jwtAuth, requireAdmin } from '../middleware/auth';
import {
  getSettings,
  updateSettings,
  getRuntimeIntegrationStatus,
  getApiStatus
} from '@modules/system/handlers/system-legacy';

const router = new Hono<{ Bindings: Bindings }>();

// Authenticated system management routes
router.get('/settings', jwtAuth, getSettings);
router.put('/settings', jwtAuth, requireAdmin(), updateSettings);
router.get('/integrations/runtime-status', jwtAuth, requireAdmin(), getRuntimeIntegrationStatus);

// Admin-only: fans out to LINE/FB APIs (cached 60 s in KV)
router.get('/api-status', jwtAuth, requireAdmin(), getApiStatus);

export default router;
