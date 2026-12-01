// Queue monitoring routes — extracted from src/index.ts
// Unified queue stats and performance

import { Hono } from 'hono';
import type { Bindings } from '../types';
import { jwtAuth } from '../middleware/auth';
import { queueMonitorHandler } from '@modules/queue/handlers/queue-monitor';

const router = new Hono<{ Bindings: Bindings }>();

router.get('/stats', jwtAuth, queueMonitorHandler.getUnifiedStats);
router.get('/performance', jwtAuth, queueMonitorHandler.getPerformanceMetrics);

export default router;
