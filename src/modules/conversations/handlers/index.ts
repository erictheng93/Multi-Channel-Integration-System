// Conversations Handlers Index
// 對話處理器索引

import { Hono } from 'hono';
import type { Bindings } from '@/types';
import conversationBulkHandler from './conversation-bulk';
import conversationAssignmentHandler from './conversation-assignment';
import conversationMessagesHandler from './conversation-messages';
import conversationReadHandler from './conversation-read';
import conversationQueriesHandler from './conversation-queries';

// 創建對話主路由器
const conversationsMainHandler = new Hono<{ Bindings: Bindings }>();

// CORS 處理已移至 src/index.ts 統一管理
// 不再需要模組級別的 CORS middleware 和 OPTIONS handler
// 全局 CORS 使用 getAllowedOrigins(env) 動態配置，來源包括：
// - FRONTEND_URL 環境變數 (生產環境必須設置)
// - BACKEND_URL 環境變數 (生產環境必須設置)
// - *.pages.dev (Cloudflare Pages preview 分支)
// - localhost:3000, 127.0.0.1:3000, localhost:8787 (開發環境)
//
// 全局 CORS middleware 在 src/index.ts (Line 106) 提供：
// - 自動 origin 驗證和 credentials 支援
// - 統一的 OPTIONS preflight 處理（Line 139）
// - Real-time updates delivered via WebSocket (Durable Objects)

// CRITICAL: Route registration order = matching priority
// More specific routes MUST be registered BEFORE generic /:id patterns.
// Hono uses first-registered, first-matched routing.

// Priority 1: /bulk (literal path before /:id patterns)
conversationsMainHandler.route('/', conversationBulkHandler);

// Priority 2: /:id/assign, /:id/unassign, /:id/transfer, /:id/close, /:id/reopen
conversationsMainHandler.route('/', conversationAssignmentHandler);

// Priority 4: /:id/messages, /:id/attachments, /:id/read (before GET /:id)
conversationsMainHandler.route('/', conversationMessagesHandler);
conversationsMainHandler.route('/', conversationReadHandler);

// Priority 5 (LAST): GET /:id and GET / (catch-all patterns)
conversationsMainHandler.route('/', conversationQueriesHandler);

// 導出路由
export { conversationsMainHandler };
export default conversationsMainHandler;
