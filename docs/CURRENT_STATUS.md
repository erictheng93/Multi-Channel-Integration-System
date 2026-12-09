# 系統當前狀態 (Current Status)

> Multi-Channel Customer Support System — 即時架構快照
> **最後更新**: 2026-12-01
> **last verified: 2026-12-01**（對照當日程式碼與 `docs/reference/api/ROUTE_TABLE.md`）
> **當前版本**: v4.0.0 (Enterprise-Ready WebSocket System)
> **架構**: WebSocket + Cloudflare Durable Objects（已取代 v3 的 SSE+KV）

---

## 1. 技術棧概覽

### 後端 (Cloudflare Workers)
| 層次 | 技術 | 用途 |
|------|------|------|
| 路由框架 | Hono.js | 輕量級 HTTP / WebSocket 路由 |
| 資料庫 | Cloudflare D1 (SQLite) + Drizzle ORM | 主要持久化 |
| 快取 | Cloudflare KV | 工作階段、設定、短期狀態 |
| 物件儲存 | Cloudflare R2 | 附件與媒體（`mcis-files`）、資料庫備份（`mcis-backups`） |
| 佇列 | Cloudflare Queues | `line-message-queue`：LINE / Shopee webhook 事件與媒體下載的非同步處理、重試，失敗進 `line-message-dlq` |
| 即時通訊 | WebSocket + Durable Objects | 對話房間、廣播、狀態同步 |
| 延遲送出 | Durable Object Alarm | 撤回窗口（`DelayedMessageBuffer`） |
| 加密 | AES-256-GCM | 渠道憑證儲存 |
| 認證 | JWT 雙重令牌 | API 與 WebSocket 共用 |
| 語言 | TypeScript strict（後端型別檢查 TS 7，前端 vue-tsc 用 TS 6） | 測試檔以外不使用 `any` |

### 前端 (Vue 3 Application)
| 層次 | 技術 |
|------|------|
| 框架 | Vue 3 + Composition API + `<script setup lang="ts">` |
| 國際化 | vue-i18n |
| 狀態 | Pinia |
| 路由 | Vue Router |
| 建置 | Vite 8 |
| 測試 | Vitest + Vue Test Utils（jsdom） |
| 設計系統 | Apple-Native Soft Minimalism（見 `docs/UIUX-Design-System.md`） |

---

## 2. 模組架構

### 後端模組 (21 個領域模組，位於 `src/modules/`)

| 類別 | 模組 |
|------|------|
| 對話與訊息 | `conversations`, `messaging`, `customer-conversations` |
| 客戶與標籤 | `customer`, `tags`, `auto-reply`, `broadcast` |
| 認證與團隊 | `auth`, `teams` |
| 渠道整合 | `integrations`, `liff` |
| 即時通訊 | `websocket`, `notifications` |
| 系統與營運 | `system`, `monitoring`, `dashboard`, `reports`, `activities`, `queue`, `file-management`, `data` |

HTTP 介面：176 行路由表 / 157 個實際端點（2026-12-01，見 `docs/reference/api/ROUTE_TABLE.md`）。各模組說明見 `docs/modules/INDEX.md`。

### Durable Objects (9 個，位於 `src/durable-objects/` + `src/services/`)

| Class Name (wrangler 綁定) | 實作檔案 | 用途 |
|---|---|---|
| `ConversationRoom` | `durable-objects/ConversationRoom.ts` | 對話房間狀態（成員、打字、線上） |
| `UserConnection` | `durable-objects/UserConnection.ts` | 單一用戶的 WebSocket 連線管理 |
| `MessageBroadcaster` | `durable-objects/MessageBroadcaster.ts` | 跨房間廣播訊息 |
| `DelayedMessageBuffer` *(alias)* | `durable-objects/DelayedMessageScheduler.ts` | 撤回窗口延遲送出（綁定 `DELAYED_MESSAGE_SCHEDULER`；class 名與檔名不同） |
| `LockCoordinator` | `services/distributed-lock-service.ts` | 分散式鎖（注意：不在 DO 資料夾） |
| `LatestMessageCacheCoordinator` | `durable-objects/LatestMessageCacheCoordinator.ts` | 仍綁定，但已不再被寫入（對話列表直接查 D1） |
| `CustomerConversationDO` | `durable-objects/CustomerConversationDO.ts` | 單一對話的 WebSocket 連線與訊息廣播（`/api/customer-ws`） |
| `CustomerMessageDO` | `durable-objects/CustomerMessageDO.ts` | 對話訊息讀寫（`/api/customer-conversations/:id/messages`） |
| `RateLimiterDO` | `durable-objects/RateLimiterDO.ts` | 速率限制（登入、LIFF 等） |

> **DO 命名小注**：`DelayedMessageScheduler` 透過 `src/index.ts`（`export { DelayedMessageScheduler as DelayedMessageBuffer }`）用 alias 對外暴露為 `DelayedMessageBuffer`，以維持 `wrangler.toml` 既有綁定不破壞遷移狀態。

---

## 3. 角色系統

### 系統角色 (System Role) — 已於 2025-10-20 簡化
```
Admin   — 全權管理（系統設定、所有團隊、所有對話）
Agent   — 客服人員（依團隊範圍工作）
```
> 舊版 `team` 系統角色已移除，相關權限轉由「團隊角色」承擔。

### 團隊角色 (Team Role) — 仍保留階層
```
Member       — 一般成員，查看團隊、成員、QR 統計
Lead         — 團隊主管，可新增 / 移除成員、調整階級較低成員的團隊角色
Supervisor   — 督導，另可更新團隊設定
```
JWT payload 包含 `primaryTeamId`、`allowedTeamIds[]`、`teamRoles{teamId: role}`，支援多團隊歸屬。對話指派 / 轉移、建立團隊、成員帳號管理與報表實際上僅 admin 可用。詳見 `docs/claude/TEAM_MANAGEMENT.md`。

---

## 4. 已完成功能（Production Ready）

逐項完成度與已知落差以 `docs/PROJECT_OVERVIEW.md` 為準，本表只列摘要。

| 領域 | 能力 |
|------|------|
| 即時通訊 | WebSocket + DO（`/api/websocket/connect`、`/api/customer-ws`），打字與線上狀態、團隊線上狀態查詢 |
| 多渠道 | LINE OA 收送完整；Shopee 聊聊（OAuth、Push webhook、回覆）；Facebook Messenger 僅收訊，送訊未接通 |
| 對話生命週期 | `active` / `assigned` / `pending` / `in-progress` / `waiting` / `closed`、結案 / 重開、團隊指派、轉移、每位客服獨立的已讀狀態、每晚自動結案閒置對話 |
| 撤回窗口 | 全域設定 0–300 秒（8 檔），DO Alarm 延遲送出、可撤回、撤回稽核日誌（僅 LINE） |
| 認證 | Cookie 式 JWT 雙令牌（access 2h / refresh 7d）+ CSRF + 自動刷新 + 多團隊 RBAC + 登入限流 |
| 檔案附件 | R2 儲存、MIME 白名單、HMAC 簽章下載、LINE 媒體代理 |
| 標籤系統 | 客戶標籤、對話標籤（批次）、conversationCount 統計 |
| 群發訊息 | 依標籤對 LINE 客戶 multicast、LINE 月配額監控 |
| 自動回覆 | 規則型自動回覆（welcome / keyword / off_hours / fallback）、營業時間（僅 LINE） |
| 通知 | 應用內通知 + WebSocket 即時推送、瀏覽器桌面通知偏好 |
| 儀表板與報表 | `/api/dashboard/summary`、`/api/dashboard/message-volume`；報表 3 種類型可實際產出（JSON / CSV） |
| 系統設定 | 系統設定讀寫（含撤回窗口）、整合憑證狀態、API 狀態探測 |
| 資料備份 | `/api/data/backup` 手動備份至 R2 + 每日 GitHub Actions 備份；無還原端點 |
| 活動日誌 | 關鍵寫入操作追蹤 + 可逆紀錄的 admin 復原 |

---

## 5. 已知缺口

- Facebook Messenger 送訊未接通（`message-delivery-service.ts` 沒有 Facebook 分支）
- 自動回覆與撤回窗口緩衝只對 LINE 生效
- 報表宣告 24 種類型，只有 3 種能產出
- Email / Push 通知 adapter 為模擬實作

---

## 6. 程式碼品質指標（截至 2026-12-01）

| 指標 | 數值 |
|------|------|
| 後端測試 | 247 檔案、2,508 個測試（`bun run test:backend:ci`） |
| 前端測試 | 254 檔案、3,810 個測試（`cd frontend && bun run test:run`） |
| TypeScript 嚴格模式 | pre-push 與 CI 執行 `tsc` / `vue-tsc` |
| ESLint | pre-push 與 CI 執行 |

---

## 7. 效能目標（v4.0.0 WebSocket）

以下為設計目標，**不是已驗證數據**。唯一的壓測紀錄（`docs/history/reports/websocket/WEBSOCKET_LOAD_TEST_REPORT_2025-10-08.md`）只測到 100 併發、P95 1795ms。

| 項目 | 目標 |
|------|------|
| WebSocket 建立 | < 100ms |
| 訊息延遲 P50 / P95 | < 200ms / < 500ms |
| 併發 WebSocket | 1000+ |
| Worker 冷啟動 | < 15ms |
| API 回應 P95 | < 200ms |
| 前端首次載入 | < 3s |
| 自動重連 | < 3s |
| 故障恢復 | < 60s |

---

## 8. 與舊版（v3.0.x）的關鍵差異

| 面向 | v3.0.1 (2025-08-26) | v4.0.0 (現行) |
|------|---------------------|---------------|
| 即時通訊 | SSE (Server-Sent Events) + KV 輪詢 | WebSocket + Durable Objects |
| 狀態管理 | KV 鍵值快取 | Durable Objects 強一致 |
| 延遲訊息 | KV 輪詢觸發 | DO Alarm 精準排程 |
| 系統角色 | 3 層（Admin/Team/Agent） | 2 層（Admin/Agent） |

> 如需查閱 v3 歷史架構，見 `docs/history/`。
