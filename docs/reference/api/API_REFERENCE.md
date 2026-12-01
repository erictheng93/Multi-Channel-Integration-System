# Multi-Channel Integration System — API Reference

**Version**: 4.0.0  
**Last Updated**: 2026-12-01  
**Production Base URL**: `https://your-api-domain.example.com`

> 本文件為「導覽級」API 參考。完整端點清單（方法、路徑、驗證、handler 位置）以 **[`ROUTE_TABLE.md`](./ROUTE_TABLE.md)** 為準；各模組行為說明與邊界案例請見 **[`docs/modules/INDEX.md`](../../modules/INDEX.md)** 內對應的模組手冊。

---

## 1. 認證

認證採 **HttpOnly cookie**，不使用 `Authorization` 標頭。`jwtAuth`（`src/middleware/auth.ts`）只讀取 cookie：

| Cookie | 內容 |
|--------|------|
| `mcis_access` | access token（2 小時，HttpOnly） |
| `mcis_refresh` | refresh token（7 天，HttpOnly） |
| `mcis_csrf` | CSRF token（前端可讀） |

- 缺少 access cookie 時回 `401`（`{ "error": "Missing or invalid auth cookie" }`）。
- `POST` / `PUT` / `PATCH` / `DELETE` 需帶 `X-CSRF-Token` 標頭，值必須等於 `mcis_csrf` cookie，否則回 `403`。
- 呼叫端需以 `credentials: 'include'` 送出 cookie。

### 1.1 登入

**端點**：`POST /api/auth/login`（公開，受 `loginRateLimiter` 與 `loginAccountCeiling` 限流）

```json
// Request
{
  "email": "user@example.com",
  "password": "your_password"
}

// Response（token 以 Set-Cookie 回傳，不在 body 中）
{
  "success": true,
  "data": {
    "agent": {
      "id": "123",
      "email": "user@example.com",
      "name": "User Name",
      "displayName": "User Name",
      "role": "agent",                      // 'admin' | 'agent'
      "primaryTeamId": 1,
      "allowedTeamIds": [1, 3],
      "teamRoles": { "1": "lead", "3": "member" },
      "isActive": true,
      "createdAt": 1714800000000
    },
    "sessionId": "...",
    "expiresIn": 7200
  },
  "timestamp": "..."
}
```

帳號需強制改密碼時，回應改為 `data.mustChangePassword: true` 與一次性 `data.tempToken`，供 `POST /api/auth/change-password` 使用。

### 1.2 刷新 Token

**端點**：`POST /api/auth/refresh`（公開，需 `mcis_refresh` cookie 與 CSRF 標頭；`authRateLimiter` 限流）

以 refresh cookie 換發新的 cookie 組（refresh token 輪替，重複使用會被拒絕並要求重新登入）。refresh 時會**重新查 DB 的 `agent_teams`**，可感應團隊歸屬異動。

### 1.3 角色與權限模型

雙層角色：
- **系統角色** (`role`)：`admin` / `agent`
- **團隊角色** (`teamRoles[teamId]`)：`member` / `lead` / `supervisor`，每團隊獨立

各端點實際的驗證要求見 [`ROUTE_TABLE.md`](./ROUTE_TABLE.md) 的「驗證」欄。詳見：[`RBAC_DESIGN.md`](../specifications/RBAC_DESIGN.md)、[`auth 模組手冊`](../../modules/auth.md)

---

## 2. 回應格式

各端點的回應型別定義在 `shared/api-contracts/`（後端以 `contractJson()` 回傳、前端以同一 contract 解析）。共通慣例如下（`src/utils/api-response.ts`）。

### 2.1 一般回應

```typescript
{
  success: true
  data: T
  message?: string
  timestamp?: string  // ISO 8601
  requestId?: string
}
```

### 2.2 分頁回應

沒有全系統統一的分頁格式，請以各端點的 contract 為準。例：
- `paginatedResponse()` helper：`data: { items, page, pageSize, limit, total, totalPages, hasNext, hasPrev }`
- `GET /api/customers/tags/available`：`data: Tag[]` 與頂層 `pagination: { page, limit, total, totalPages, hasNext, hasPrev }`
- `GET /api/tags/:id/customers`：`data: { customers, pagination: { page, limit, total, totalPages } }`

### 2.3 錯誤回應

```typescript
// errorResponse() / notFoundResponse() / badRequestResponse() …
{
  success: false
  error: string          // 人類可讀訊息
  code?: string          // 例如 'NOT_FOUND'、'VALIDATION_ERROR'
  timestamp: string
  requestId: string
}

// validationErrorResponse()：HTTP 422
{
  success: false
  error: 'Validation failed'
  data: { code: 'VALIDATION_ERROR', errors: Array<{ field: string; message: string }> }
  timestamp: string
  requestId: string
}
```

部分中介層（例如 `jwtAuth` 的 401/403）只回 `{ error: string }`。

常見 HTTP 狀態：`400` 請求錯誤 / `401` 未認證 / `403` 權限不足或 CSRF 不符 / `404` 找不到（含不可見的資源）/ `409` 衝突 / `422` 驗證錯誤 / `429` 速率限制 / `5xx` 伺服器錯誤。

---

## 3. 模組 API 索引

下表給高階分類；各前綴下的完整端點見 [`ROUTE_TABLE.md`](./ROUTE_TABLE.md) 對應章節。

### 對話與訊息
| 模組 | 主要端點前綴 | 文件 |
|------|------------|------|
| Conversations | `/api/conversations` | [conversations.md](../../modules/conversations.md) |
| Messaging（訊息匯出） | `/api/messages/export` | [messaging.md](../../modules/messaging.md) |
| Customer Conversations | `/api/customer-conversations`, `/api/customer-ws` | [customer-conversations.md](../../modules/customer-conversations.md) |
| Broadcasts | `/api/broadcasts` | [broadcast.md](../../modules/broadcast.md) |

### 客戶與標籤
| 模組 | 主要端點前綴 | 文件 |
|------|------------|------|
| Customers | `/api/customers` | [customer.md](../../modules/customer.md) |
| Tags | `/api/tags` | [tags.md](../../modules/tags.md)、[TAG_API_REFERENCE.md](./TAG_API_REFERENCE.md) |
| Auto-Reply | `/api/auto-reply` | [auto-reply.md](../../modules/auto-reply.md) |

### 認證與團隊
| 模組 | 主要端點前綴 | 文件 |
|------|------------|------|
| Auth | `/api/auth` | [auth.md](../../modules/auth.md) |
| Teams（含成員管理） | `/api/teams` | [teams.md](../../modules/teams.md) |
| Activities | `/api/activities` | [activities.md](../../modules/activities.md) |

### 渠道整合
| 模組 | 主要端點前綴 | 文件 |
|------|------------|------|
| Integrations | `/api/channels`, `/api/integrations/shopee` | [integrations.md](../../modules/integrations.md) |
| Webhooks | `/api/webhook`, `/api/webhook/shopee`, `/api/webhooks/facebook` | [integrations.md](../../modules/integrations.md) |
| LIFF | `/api/liff` | [liff.md](../../modules/liff.md) |

### 即時通訊
| 模組 | 主要端點前綴 | 文件 |
|------|------------|------|
| WebSocket | `/api/websocket`, `/api/team/presence` | [websocket.md](../../modules/websocket.md) |
| Notifications | `/api/notifications` | [notifications.md](../../modules/notifications.md) |

### 系統與營運
| 模組 | 主要端點前綴 | 文件 |
|------|------------|------|
| System | `/api/system`, `/api/health` | [system.md](../../modules/system.md) |
| Monitoring | `/api/monitoring/health` | [monitoring.md](../../modules/monitoring.md) |
| Dashboard | `/api/dashboard` | [`ROUTE_TABLE.md`](./ROUTE_TABLE.md) §15 |
| Reports | `/api/reports` | [reports.md](../../modules/reports.md) |
| File Management | `/api/files` | [file-management.md](../../modules/file-management.md) |
| Data Backup | `/api/data/backup` | [data.md](../../modules/data.md) |
| Admin | `/api/admin/migrations` | [`ROUTE_TABLE.md`](./ROUTE_TABLE.md) §23 |

### 模組級 API 規格（如有獨立規格書）
- [`TAG_API_REFERENCE.md`](./TAG_API_REFERENCE.md)

---

## 4. WebSocket 連線

即時通訊由 WebSocket + Durable Objects 提供（無 SSE）。

**端點**：`GET /api/websocket/connect`（HTTP Upgrade；`websocketAuth`，以 `mcis_access` cookie 驗證）

- 帶 `?conversationId=<id>` 時轉發到該對話的 `ConversationRoom` DO；未帶時轉發到使用者的 `UserConnection` DO。
- `Origin` 不在允許清單時回 `403`；WebSocket 被遷移設定關閉時回 `503`；超過連線上限時回 `429`。

詳見 [`websocket 模組手冊`](../../modules/websocket.md) 與 [`ROUTE_TABLE.md`](./ROUTE_TABLE.md) §19。

---

## 5. 速率限制

`createRateLimiter()`（`src/middleware/rate-limiter.ts`）以 `RateLimiterDO` 計數，限額依端點而定（例如登入的 `loginRateLimiter` 與 `loginAccountCeiling`、refresh 的 `authRateLimiter`）。超限回 `429 Too Many Requests`。

---

## 6. CORS

由 `src/config/cors.ts` 統一管理（全域中介層，直接回應所有 `OPTIONS` 預檢）。允許：
- 標頭：`Content-Type`, `Authorization`, `X-Requested-With`, `Accept`, `X-Session-Id`, `X-Conversation-Id`, `X-Context-Team-ID`, `X-CSRF-Token`
- 方法：`GET, POST, PUT, DELETE, OPTIONS, PATCH`
- `Access-Control-Allow-Credentials: true`，預檢快取 `Access-Control-Max-Age: 86400`

---

## 7. 版本管理

| 變更類型 | 處理 |
|---------|------|
| Breaking change | 主版號 +1（v4 → v5），CHANGELOG 標 BREAKING |
| 新增端點 | 次版號 +1 |
| 修補 | 修訂號 +1 |

> v3 → v4 重大變更（移除 SSE、簡化角色、團隊指派專屬）的完整對照見 [`docs/CURRENT_STATUS.md`](../../CURRENT_STATUS.md) §8。

---

## 8. 與 v3 (v2.0.0 規格) 差異速查

| 面向 | v3 (v2.0.0 docs) | v4 (本文件) |
|------|------------------|-------------|
| 即時通訊 | WebSocket + SSE 雙通道 | **僅 WebSocket** |
| JWT Payload | 單團隊 | 多團隊（`primaryTeamId` + `allowedTeamIds[]` + `teamRoles{}`） |
| 對話指派 | 個人或團隊 | **僅團隊** |
| 系統角色 | admin / team / agent | **admin / agent** |
| Durable Objects | 7 個 | **9 個**（見 `wrangler.toml`） |

---

## 9. 相關文件

- [`ROUTE_TABLE.md`](./ROUTE_TABLE.md) — 完整 HTTP 路由總表（執行期產生）
- [`docs/PROJECT_OVERVIEW.md`](../../PROJECT_OVERVIEW.md) — 系統對外完整描述
- [`docs/CURRENT_STATUS.md`](../../CURRENT_STATUS.md) — v4 系統現況快照
- [`docs/modules/INDEX.md`](../../modules/INDEX.md) — 模組使用者手冊
- [`docs/architecture/`](../../architecture/) — 系統設計與架構決策
- [`docs/guides/`](../../guides/) — 部署、KV、效能優化等指南
