#  Documentation Index

> Multi-Channel Customer Support System — the single top-level index of the living documentation in `docs/`.
> Folder layout and the rule for where new docs go: [reference/DOCUMENTATION_STRUCTURE.md](reference/DOCUMENTATION_STRUCTURE.md).

Last verified: 2026-12-01

Ground truth is the code. For "does endpoint X exist", use [reference/api/ROUTE_TABLE.md](reference/api/ROUTE_TABLE.md); for the database, [architecture/SCHEMA.md](architecture/SCHEMA.md) (generated from production). Project rules for AI sessions are in the repo root [CLAUDE.md](../CLAUDE.md); the project front page is [README.md](../README.md).

---

## Top level (`docs/`)

- [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md) - 功能總覽，逐項標註完成度與程式碼佐證（功能的單一事實來源）
- [CURRENT_STATUS.md](CURRENT_STATUS.md) - 系統現況快照：技術棧、模組架構、角色、已知缺口
- [UIUX-Design-System.md](UIUX-Design-System.md) - Apple-Native Soft Minimalism 設計系統（所有前端 UI 必須遵循）
- [WORKSPACE_BOUNDARIES.md](WORKSPACE_BOUNDARIES.md) - Root 與 `frontend/` 兩個 Bun package 的邊界
- [CONTRIBUTING.md](CONTRIBUTING.md) - 文件貢獻指南
- [MASTER_USER_FLOW.html](MASTER_USER_FLOW.html) - 四種角色（客戶 / 客服 / 團隊主管 / Admin）一頁式流程圖，瀏覽器直接開啟

## Architecture Decision Records (`adr/`)

- [0001-per-rule-push-fallback.md](adr/0001-per-rule-push-fallback.md) - 自動回覆的 Push API 逐規則選用性 fallback
- [0002-message-lifecycle-consistency.md](adr/0002-message-lifecycle-consistency.md) - 訊息生命週期與一致性保證（drill 1-3 已隨 staging 路由移除）
- [0003-recall-window-delivery-architecture.md](adr/0003-recall-window-delivery-architecture.md) - 撤回時間窗與投遞架構
- [0004-per-agent-conversation-read-state.md](adr/0004-per-agent-conversation-read-state.md) - 每位客服獨立的已讀 / 未讀狀態

## Architecture (`architecture/`) — [folder index](architecture/INDEX.md)

- [DURABLE_OBJECTS.md](architecture/DURABLE_OBJECTS.md) - 9 個 Durable Object：用途、呼叫者、alarm 停止條件、WebSocket 與客戶訊息路徑
- [SCHEMA.md](architecture/SCHEMA.md) - 資料庫結構，由正式庫產生（`bun run db:doc:schema`），不可手改
- [ROUTE_REGISTRATION_ORDER.md](architecture/ROUTE_REGISTRATION_ORDER.md) - Hono 路由註冊順序與優先級
- [REALTIME_PRESENCE.md](architecture/REALTIME_PRESENCE.md) - 團隊線上狀態與 WebSocket 指標端點
- [HARDCODING_BEST_PRACTICES.md](architecture/HARDCODING_BEST_PRACTICES.md) - 常數與硬編碼規範
- [database/MIGRATION_CHANGELOG.md](architecture/database/MIGRATION_CHANGELOG.md) - 遷移紀錄與執行方式（另有 `docs/architecture/database/seeds/update-admin.sql` 範本）

## Claude Code reference (`claude/`) — [folder index](claude/INDEX.md)

- [ENVIRONMENT_CONFIG.md](claude/ENVIRONMENT_CONFIG.md) - 三層環境設定（env → runtime config → 程式）
- [ROUTE_REGISTRATION.md](claude/ROUTE_REGISTRATION.md) - 新增端點時的路由註冊規則
- [TEAM_MANAGEMENT.md](claude/TEAM_MANAGEMENT.md) - 雙層角色、多團隊與排序
- [TESTING.md](claude/TESTING.md) - 測試策略與指令

## Development (`development/`) — [folder index](development/INDEX.md)

- [BROADCAST_PHASE2_MULTI_TAG_SPEC.md](development/BROADCAST_PHASE2_MULTI_TAG_SPEC.md) - 群發 Phase 2 多標籤受眾規格（尚未實作）
- [components/EmptyState.md](development/components/EmptyState.md) - `EmptyState` 元件
- [components/FileUpload.md](development/components/FileUpload.md) - `FileUpload` 元件
- [components/LoadingSpinner.md](development/components/LoadingSpinner.md) - `LoadingSpinner` 元件
- [components/Login.md](development/components/Login.md) - 登入頁行為與驗證
- [frontend/OPTIMISTIC_UI_UPDATE_GUIDE.md](development/frontend/OPTIMISTIC_UI_UPDATE_GUIDE.md) - 樂觀 UI 更新模式
- [tools/ROUTE_CONFLICT_DETECTOR.md](development/tools/ROUTE_CONFLICT_DETECTOR.md) - `bun run check:routes` 路由衝突偵測

## Guides (`guides/`) — [folder index](guides/INDEX.md)

- [DEPLOYMENT.md](guides/DEPLOYMENT.md) - Worker / 前端部署、正式環境防護、D1 遷移、部署後檢查、回滾
- [CUSTOMER_COLLECTION_GUIDE.md](guides/CUSTOMER_COLLECTION_GUIDE.md) - LINE / Facebook 客戶資料收集
- [DELAYED_MESSAGING_GUIDE.md](guides/DELAYED_MESSAGING_GUIDE.md) - 撤回窗口（延遲投遞）操作摘要
- [KV_BEST_PRACTICES.md](guides/KV_BEST_PRACTICES.md) - Cloudflare KV 使用方式
- [LIFF_SETUP_GUIDE.md](guides/LIFF_SETUP_GUIDE.md) - LINE LIFF 設定（團隊 QR Code 綁定）
- [R2_CUSTOM_DOMAIN_SETUP.md](guides/R2_CUSTOM_DOMAIN_SETUP.md) - R2 bucket 與公開網址
- [features/DELAYED_MESSAGE_FEATURE.md](guides/features/DELAYED_MESSAGE_FEATURE.md) - 撤回窗口一頁式功能總覽
- [troubleshooting/debug-line-webhook.md](guides/troubleshooting/debug-line-webhook.md) - LINE webhook 除錯
- [troubleshooting/ROUTE_ERROR_VISUALIZATION_GUIDE.md](guides/troubleshooting/ROUTE_ERROR_VISUALIZATION_GUIDE.md) - 路由錯誤定位

## Module manuals (`modules/`) — [folder index](modules/INDEX.md)

One manual per backend module in `src/modules/` (21):
[activities](modules/activities.md) ·
[auth](modules/auth.md) ·
[auto-reply](modules/auto-reply.md) ·
[broadcast](modules/broadcast.md) ·
[conversations](modules/conversations.md) ·
[customer](modules/customer.md) ·
[customer-conversations](modules/customer-conversations.md) ·
[dashboard](modules/dashboard.md) ·
[data](modules/data.md) ·
[file-management](modules/file-management.md) ·
[integrations](modules/integrations.md) ·
[liff](modules/liff.md) ·
[messaging](modules/messaging.md) ·
[monitoring](modules/monitoring.md) ·
[notifications](modules/notifications.md) ·
[queue](modules/queue.md) ·
[reports](modules/reports.md) ·
[system](modules/system.md) ·
[tags](modules/tags.md) ·
[teams](modules/teams.md) ·
[websocket](modules/websocket.md)

## Operations (`operations/`)

- [BACKUP_AND_RESTORE.md](operations/BACKUP_AND_RESTORE.md) - D1 備份與還原手冊
- [BACKUP_MECHANISM.md](operations/BACKUP_MECHANISM.md) - 備份了什麼、為什麼這樣設計、缺口
- [API_METRICS_SETUP.md](operations/API_METRICS_SETUP.md) - API 監控頁的 Analytics Engine 設定

## Reference (`reference/`) — [folder index](reference/INDEX.md)

- [api/ROUTE_TABLE.md](reference/api/ROUTE_TABLE.md) - 執行期路由表快照（176 條，含驗證、呼叫者、handler 位置）
- [api/API_REFERENCE.md](reference/api/API_REFERENCE.md) - 依模組整理的 API 參考
- [api/TAG_API_REFERENCE.md](reference/api/TAG_API_REFERENCE.md) - 標籤 API
- [FUNCTIONAL_SPEC.md](reference/FUNCTIONAL_SPEC.md) / [FUNCTIONAL_SPEC_TW.md](reference/FUNCTIONAL_SPEC_TW.md) - 功能規格（英文版另列端點）
- [specifications/ENTERPRISE_ROLES_SYSTEM.md](reference/specifications/ENTERPRISE_ROLES_SYSTEM.md) - 角色權限規格
- [specifications/RBAC_DESIGN.md](reference/specifications/RBAC_DESIGN.md) - RBAC 設計
- [standards/BRD.md](reference/standards/BRD.md) / [BRD_TW.md](reference/standards/BRD_TW.md) - 業務需求文件
- [standards/FRS_TW.md](reference/standards/FRS_TW.md) - 功能需求規範摘要
- [standards/SRS_TW.md](reference/standards/SRS_TW.md) - 系統需求規範摘要
- [standards/NAMING_CONVENTIONS.md](reference/standards/NAMING_CONVENTIONS.md) - 分層命名規範
- [standards/PATH_ALIAS_GUIDE.md](reference/standards/PATH_ALIAS_GUIDE.md) - TypeScript 路徑別名
- [standards/MODULE_EXPORT_STANDARD.md](reference/standards/MODULE_EXPORT_STANDARD.md) - 模組 `index.ts` 匯出結構
- [DOCUMENTATION_STRUCTURE.md](reference/DOCUMENTATION_STRUCTURE.md) - `docs/` 目錄結構與文件歸檔規則

## Specs in progress (`specs/`)

- [shopee-chat-phase-1.md](specs/shopee-chat-phase-1.md) - 蝦皮聊聊接入 Phase 1：呼叫查核、準備度、驗收步驟
- [shopee-chat-applications.md](specs/shopee-chat-applications.md) - 蝦皮 Go-Live 表單與 Chat API 申請草稿

---

## Archives and working records (not kept current)

These folders are records, not documentation of the current system. Do not implement from them.

- [`history/`](history/INDEX.md) - Retired docs and point-in-time reports, moved here with `git mv`. Subfolders: `analytics/`, `api/`, `architecture/` (with `database/`, `performance/`, `security/`, `websocket/`), `audits/`, `claude/`, `deployment/`, `fixes/`, `frontend/`, `guides/`, `implementation/`, `message-search/`, `migration/`, `modules/`, `proposals/`, `reference/`, `refactoring/`, `reports/` (by topic), `specs/` (with `recall-window/`), `testing/` (with `validation/`), `tools/`.
- [`audits/`](audits/) - One-off audits: Durable Object cost audit (2026-10-13), issue #62 fix audit, issue #86 read-visibility notes.
- [`refactor/`](refactor/) - Rust backend rewrite: architecture decision and clean-room behavioural spec (drafts).
- [`superpowers/`](superpowers/) - Feature design specs (`specs/`) and implementation plans (`plans/`) written while building features.
