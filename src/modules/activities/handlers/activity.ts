// 活動記錄處理器 - Updated to use modularized Activities
import { Hono } from 'hono'
import type { Bindings } from '@/types'
import { activityHandler as moduleActivityHandler } from '@modules/activities'
import activityRestoreHandler from '@modules/activities/handlers/activity-restore'
import { jwtAuth } from '@/middleware/auth'
import { requireIntId } from '@/middleware/param-validator'

// Create Hono router for activities
const router = new Hono<{ Bindings: Bindings }>()

// CORS 處理已移至 src/index.ts 統一管理
// 不再需要 handler 級別的 CORS middleware

// Register all activity routes
// ==================== Priority 1: SPECIFIC routes (most specific first) ====================
router.get('/overview', jwtAuth, moduleActivityHandler.getOverview)
router.get('/export', jwtAuth, moduleActivityHandler.exportCsv)

// ==================== Priority 2: PARAMETERIZED routes ====================
router.use('/:id/restore', jwtAuth, requireIntId())
router.route('/:id/restore', activityRestoreHandler)

// ==================== Priority 3: WILDCARD routes (must be last) ====================
router.get('/', jwtAuth, moduleActivityHandler.list)

// Export the Hono router
export const activityHandler = router
