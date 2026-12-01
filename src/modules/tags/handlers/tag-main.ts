// src/modules/tags/handlers/tag-main.ts
// Tag management handler - main router

import { Hono } from 'hono';
import type { Bindings } from '@/types';
import { tagHandler } from '../services/tag-service';
import { jwtAuth, requireAdmin } from '@/middleware/auth';

const tagMainHandler = new Hono<{ Bindings: Bindings }>();

// CORS handling moved to src/index.ts unified management
// No handler-level CORS middleware needed

// Apply JWT auth middleware to all endpoints
tagMainHandler.use('/*', jwtAuth);
tagMainHandler.on(['POST', 'PUT', 'DELETE'], '/*', requireAdmin());

// ========================================
// Tag management endpoints
// Route registration order: STATIC -> SPECIFIC -> PARAMETERIZED -> WILDCARD
// ========================================

// ==================== Priority 2: PARAMETERIZED multi-segment routes ====================
// Get tag usage statistics
tagMainHandler.get('/:id/stats', tagHandler.getUsageStats);

// Get tag's customer list
tagMainHandler.get('/:id/customers', tagHandler.getTagCustomers);

// Get tag's conversation list
tagMainHandler.get('/:id/conversations', tagHandler.getTagConversations);

// ==================== Priority 3: PARAMETERIZED single-segment routes ====================
// Update tag
tagMainHandler.put('/:id', tagHandler.update);

// Delete tag (soft delete)
tagMainHandler.delete('/:id', tagHandler.delete);

// ==================== Priority 4: WILDCARD routes ====================
// Create tag
tagMainHandler.post('/', tagHandler.create);

export default tagMainHandler;
