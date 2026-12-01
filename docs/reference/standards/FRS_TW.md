# 功能需求規範（FRS）

> 多渠道客服整合系統 — 功能需求規範摘要（繁體中文版）  
> **版本**: 2.0（對應 v4.0.0）  
> **最後更新**: 2026-05-04  
> **完整英文版**: [FRS.md](../../history/specs/FRS.md)（2025-08 的 v1.0 基準，已歸檔；其中的 handler 檔名與數字已不符現況，僅供歷史參考）

---

## 1. 文件目的

本規範定義系統實作的功能需求（Functional Requirements），按模組編號（如 `FR-AUTH-001`），用於開發、測試、驗收。本繁中版聚焦摘要與重點變更，細節請見英文版。

---

## 2. 系統範圍（21 個後端模組）

| 類別 | 模組 |
|------|------|
| 對話與訊息 | conversations, messaging, customer-conversations, broadcast |
| 客戶與標籤 | customer, tags, auto-reply |
| 認證與團隊 | auth, teams, activities |
| 渠道整合 | integrations, liff |
| 即時通訊 | websocket, notifications |
| 系統與營運 | system, data, dashboard, monitoring, reports, queue, file-management |

詳見 [`docs/modules/INDEX.md`](../../modules/INDEX.md)。

---

## 3. 認證與授權

### 3.1 登入（FR-AUTH-001 ~ 003）
- Email + 密碼登入
- JWT 雙令牌（access 2 小時、refresh 7 天）
- Refresh 端點重查 DB（可感應團隊異動）
- 登入限流：每 IP 與每帳號（跨 IP）上限（`src/middleware/rate-limiter.ts`）

### 3.2 角色與權限（FR-AUTH-004，v4 重大變更）

採用「**雙層角色**」取代 v3 的 3 層階層：

**系統角色（2 層）**：
- **Admin** — 全系統存取
- **Agent** — 須透過團隊角色取得對話存取

**團隊角色（3 層，每團隊獨立）**：
- **Supervisor** — 可編輯團隊資訊、管理成員角色
- **Lead** — 團隊主管，成員管理
- **Member** — 一般客服

**JWT Payload 內含**：`role` / `primaryTeamId` / `allowedTeamIds[]` / `teamRoles{teamId: roleInTeam}`

**重要**：
- 同一 Agent 可在不同團隊扮演不同角色
- 對話**僅指派給團隊**（v4 移除個人指派）
- 詳見 [`RBAC_DESIGN.md`](../specifications/RBAC_DESIGN.md)

### 3.3 工作階段管理（FR-AUTH-005）
- JWT 存於 httpOnly cookie，搭配 CSRF cookie；工作階段記錄存於 KV（`SESSIONS`，24 小時 TTL）
- 登出時撤銷 access token（以 `jti` 寫入 KV 撤銷清單）
- 以 refresh cookie 呼叫 `POST /api/auth/refresh` 換發

---

## 4. 對話管理

- **狀態**：`active` / `assigned` / `pending` / `in-progress` / `waiting`，結案後為 `closed`
- **指派**：僅指派給「團隊」（`assignedTeamId`）
- **轉移**：跨團隊轉移寫入 `conversationTransfers` 表
- **批次操作**：`POST /api/conversations/bulk`（assign、close、reopen、set_priority、add_tags、remove_tags）

---

## 5. 訊息核心

- **撤回**：寄件者（或 admin）可收回；撤回窗口內收回則客戶完全不會收到（見第 6 節）
- **對話內搜尋**：`GET /api/conversations/:id/messages/search`
- **匯出**：`GET /api/messages/export`
- **附件**：R2 儲存
- **回覆鏈**：`replyToMessageId` + `threadId`
- **@mention**：自動觸發提及通知

---

## 6. 撤回窗口（延遲發送）

- 管理員設定 `advanced.recallWindowSeconds`：0（關閉）/ 30 / 60 / 120 / 300 秒
- 窗口 > 0 時訊息先入庫為 `buffered`，由 `DelayedMessageScheduler` DO 的 Alarm 到期後才實際發送
- 窗口內撤回即取消發送；已送達的 LINE 訊息不可撤回
- 詳見 [ADR 0003](../../adr/0003-recall-window-delivery-architecture.md)

---

## 7. 多渠道整合

- LINE OA（含 LIFF）、Facebook Messenger
- AES-256-GCM 憑證加密
- HMAC-SHA256 Webhook 簽章驗證（timing-safe）
- JSON 設定欄位（加新平台不需 schema 變動）

---

## 8. 即時通訊

- WebSocket + Durable Objects（v4 取代 v3 SSE）
- 1000+ 併發連線
- 多分頁同步、自動重連、心跳偵測

---

## 9. 自動回覆

- 規則引擎（keyword / regex / 訊息類型 / 非營業時間 / welcome）
- AND / OR 條件邏輯
- 動作鏈（文字 + 圖 + Flex Message）
- 營業時間排程（每週各日 + 時區）

---

## 10. 通知系統

- 多通道：WebSocket / Email / Push（`src/modules/notifications/adapters/`）
- 使用者通知設定（`/api/notifications/settings`）

---

## 11. 報表與分析

- Reports 多種報表類型（`ReportType`，見 `src/modules/reports/types/report-core-types.ts`）
- 排程寄送（`report-scheduler-service.ts`）

---

## 12. 活動日誌

- 重要動作寫入活動紀錄（`/api/activities`）
- 角色可見性（admin 看全部、agent 看自己）

---

## 13. 與 v3 重大差異

| 面向 | v3 | v4 |
|------|----|----|
| 即時通訊 | SSE + KV 輪詢 | WebSocket + DO |
| 系統角色 | 3 層 | 2 層 |
| 對話指派 | 個人 + 團隊 | 僅團隊 |
| 多團隊 | 受限 | 完整支援 |

---

## 14. 相關文件

- [`FRS.md`](../../history/specs/FRS.md) — 英文版（歷史基準，已歸檔）
- [`SRS_TW.md`](./SRS_TW.md) — 系統需求規範
- [`BRD.md`](./BRD.md) / [`BRD_TW.md`](./BRD_TW.md) — 業務需求文件
- [`RBAC_DESIGN.md`](../specifications/RBAC_DESIGN.md) — 權限矩陣
- [`docs/modules/INDEX.md`](../../modules/INDEX.md) — 模組使用者手冊
