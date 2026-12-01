# Tag Management API Reference
# 標籤管理 API 參考文檔

##  (Overview)

標籤系統提供標籤的建立、更新、軟刪除、使用統計，以及「標籤 → 客戶 / 對話」查詢。標籤套用在客戶上（`customer_tags`）；對話透過客戶取得標籤。

**基礎路徑 (Base Path)**: `/api/tags`（建立、更新、刪除、統計、關聯查詢）；標籤列表與客戶標籤指派位於 `/api/customers`。

完整端點與驗證要求以 [`ROUTE_TABLE.md`](./ROUTE_TABLE.md) §6、§7 為準；請求與回應型別定義在 `shared/api-contracts/tags.ts`。

---

##  標籤系統特性

-  **建立、更新、軟刪除** - 標籤名稱、顏色、描述、啟用狀態
-  **全局標籤** - 新建標籤一律為全局標籤（`teamId` 為 `null`）；請求中的 `teamId` 會被忽略
-  **使用統計** - 追蹤標籤使用情況和趨勢
-  **客戶關聯** - 以新清單取代客戶的全部標籤
-  **對話關聯** - 查詢帶有此標籤之客戶的對話
-  **團隊範圍過濾** - 統計與關聯列表依呼叫者的團隊範圍過濾（admin 看全部）
-  **活動紀錄** - 建立、更新、刪除寫入可還原的活動紀錄

---

##  認證 (Authentication)

所有端點都需要 JWT 認證。認證採 HttpOnly cookie（`mcis_access`），寫入請求另需 `X-CSRF-Token` 標頭（值等於 `mcis_csrf` cookie）。詳見 [`API_REFERENCE.md`](./API_REFERENCE.md) §1。

### 權限等級 (Permission Levels)

`/api/tags` 的 handler 沒有角色檢查：任何已登入使用者都可以建立、更新、刪除標籤。列表與統計結果依團隊範圍過濾。

---

##  API 端點總覽

| 方法 | 路徑 | 用途 |
|------|------|------|
| GET | `/api/customers/tags/available` | 標籤列表（標籤選擇器） |
| POST | `/api/tags` | 建立標籤 |
| PUT | `/api/tags/:id` | 更新標籤 |
| DELETE | `/api/tags/:id` | 軟刪除標籤 |
| GET | `/api/tags/:id/stats` | 標籤使用統計 |
| GET | `/api/tags/:id/customers` | 帶有此標籤的客戶 |
| GET | `/api/tags/:id/conversations` | 帶有此標籤之客戶的對話 |
| GET | `/api/customers/:customerId/tags` | 客戶的標籤 |
| PUT | `/api/customers/:customerId/tags` | 以新清單取代客戶的全部標籤 |

---

##  CRUD 操作

### GET /api/customers/tags/available

獲取啟用中的標籤列表（支持分頁和搜索），依名稱排序

**認證 (Authentication)**: JWT 必需

**查詢參數 (Query Parameters)**:
| 參數 | 類型 | 必需 | 預設值 | 說明 |
|------|------|------|--------|------|
| `page` | integer |  | 1 | 頁碼 |
| `pageSize` | integer |  | 100 | 每頁筆數 |
| `search` | string |  | - | 搜索標籤名稱或描述（`%`、`_` 視為字面字元） |
| `includeGlobal` | boolean |  | true | 是否包含全局標籤 |

有主團隊（`primaryTeamId`）的非 admin 只會看到該團隊的標籤，以及 `includeGlobal=true` 時的全局標籤。

**回應範例 (Response Example)**:
```json
{
  "success": true,
  "data": [
    {
      "id": 2,
      "name": "follow-up",
      "color": "#3B82F6",
      "description": "Requires follow-up action",
      "teamId": null,
      "isActive": true,
      "createdBy": "admin-001",
      "createdAt": "2025-11-01T10:00:00.000Z",
      "updatedAt": "2025-11-13T10:00:00.000Z",
      "customerCount": 28,
      "conversationCount": 15
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 100,
    "total": 1,
    "totalPages": 1,
    "hasNext": false,
    "hasPrev": false
  },
  "message": "Available tags retrieved successfully"
}
```

---

### POST /api/tags

創建新標籤

**認證 (Authentication)**: JWT 必需

**請求體 (Request Body)**:
```json
{
  "name": "urgent",
  "color": "#EF4444",
  "description": "Urgent matters requiring immediate attention"
}
```

**欄位說明 (Field Description)**:
| 欄位 | 類型 | 必需 | 說明 |
|------|------|------|------|
| `name` | string | 是 | 標籤名稱；不可與其他啟用中的標籤重名 |
| `color` | string |  | HEX 顏色碼 `#RGB` 或 `#RRGGBB`（預設 `#3B82F6`，存成大寫 6 位） |
| `description` | string |  | 標籤描述 |
| `teamId` | integer |  | 會被忽略；標籤一律建立為全局標籤 |

**回應範例 (Response Example)**（HTTP 201）:
```json
{
  "success": true,
  "data": {
    "id": 3,
    "name": "urgent",
    "color": "#EF4444",
    "description": "Urgent matters requiring immediate attention",
    "teamId": null,
    "isActive": true,
    "createdBy": "agent-001",
    "customerCount": 0,
    "conversationCount": 0,
    "createdAt": "2025-11-13T10:00:00.000Z",
    "updatedAt": "2025-11-13T10:00:00.000Z"
  },
  "message": "Tag created successfully"
}
```

**錯誤回應 (Error Response)**:
- 缺少 `name` → `400`（`error: "Tag name is required"`）
- `color` 格式錯誤 → `422` 驗證錯誤（`data.errors[0].field` 為 `color`）
- 名稱已存在 → `409`（`error: "Tag name already exists"`）

```json
{
  "success": false,
  "error": "Tag name already exists",
  "code": "INTERNAL_ERROR",
  "timestamp": "2025-11-13T10:00:00.000Z",
  "requestId": "req_..."
}
```

---

### PUT /api/tags/:id

更新標籤資訊（只更新有提供的欄位）

**認證 (Authentication)**: JWT 必需

**路徑參數 (Path Parameters)**:
| 參數 | 類型 | 說明 |
|------|------|------|
| `id` | integer | 標籤 ID（必須為正整數，否則 `400`） |

**請求體 (Request Body)**:
```json
{
  "name": "urgent-priority",
  "color": "#DC2626",
  "description": "Updated description",
  "isActive": true
}
```

**欄位說明 (Field Description)**:
| 欄位 | 類型 | 必需 | 說明 |
|------|------|------|------|
| `name` | string |  | 新的標籤名稱（與其他啟用中標籤重名時回 `422`） |
| `color` | string |  | 新的 HEX 顏色碼（格式錯誤時回 `422`） |
| `description` | string |  | 新的描述 |
| `isActive` | boolean |  | 是否啟用 |

**回應範例 (Response Example)**:
```json
{
  "success": true,
  "data": {
    "id": 1,
    "name": "urgent-priority",
    "color": "#DC2626",
    "description": "Updated description",
    "teamId": null,
    "isActive": true,
    "createdBy": "agent-001",
    "customerCount": 45,
    "conversationCount": 32,
    "createdAt": "2025-11-01T10:00:00.000Z",
    "updatedAt": "2025-11-13T10:15:00.000Z"
  },
  "message": "Tag updated successfully"
}
```

沒有任何欄位變更時回 `message: "Tag is unchanged"`（此時 `customerCount` / `conversationCount` 為 0）。標籤不存在或已刪除時回 `404`。

---

### DELETE /api/tags/:id

刪除標籤（軟刪除）

**認證 (Authentication)**: JWT 必需

**回應範例 (Response Example)**:
```json
{
  "success": true,
  "message": "Tag deleted successfully"
}
```

**注意事項 (Notes)**:
- 這是軟刪除：`is_active` 設為 0，並寫入 `deleted_at`
- 已關聯的客戶標籤（`customer_tags`）不會被刪除
- 已刪除的標籤無法透過 `PUT` 重新啟用（回 `404`）；可由 admin 透過 `POST /api/activities/:id/restore` 還原對應的刪除紀錄

---

##  統計與分析

### GET /api/tags/:id/stats

獲取標籤使用統計（客戶與對話依呼叫者的團隊範圍過濾）

**認證 (Authentication)**: JWT 必需

**回應範例 (Response Example)**:
```json
{
  "success": true,
  "data": {
    "tagInfo": {
      "id": 1,
      "name": "urgent",
      "color": "#EF4444"
    },
    "customers": {
      "total": 45,
      "byPlatform": {
        "line": 32,
        "facebook": 13
      }
    },
    "conversations": {
      "total": 32,
      "active": 18,
      "closed": 14
    },
    "usageTrend": [
      { "date": "2025-11-13", "assignments": 8 },
      { "date": "2025-11-12", "assignments": 5 }
    ],
    "topAssigners": [
      { "name": "John Doe", "assignments": 15 }
    ]
  },
  "message": "Tag usage statistics retrieved successfully"
}
```

**數據說明 (Data Description)**:
- **customers**: 使用該標籤的客戶統計（`byPlatform` 只計 `line` 與 `facebook`）
- **conversations**: 這些客戶的對話統計（`active`、`closed` 依對話狀態）
- **usageTrend**: 最近 30 天每日指派次數
- **topAssigners**: 最近 30 天指派次數最多的前 10 名

---

### GET /api/tags/:id/customers

獲取使用該標籤的客戶列表（依指派時間新到舊）

**認證 (Authentication)**: JWT 必需

**查詢參數 (Query Parameters)**:
| 參數 | 類型 | 必需 | 預設值 | 說明 |
|------|------|------|--------|------|
| `page` | integer |  | 1 | 頁碼 |
| `limit` | integer |  | 50 | 每頁筆數（最大 100） |

**回應範例 (Response Example)**:
```json
{
  "success": true,
  "data": {
    "customers": [
      {
        "id": 123,
        "platform": "line",
        "platform_user_id": "U1234567890abcdef",
        "display_name": "John Customer",
        "avatar_url": "https://...",
        "email": "john@example.com",
        "phone": "+886912345678",
        "created_at": "2025-10-01T10:00:00.000Z",
        "assigned_at": "2025-11-13T10:00:00.000Z",
        "assigned_by": "agent-001"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 45,
      "totalPages": 3
    }
  },
  "message": "Tag customers retrieved successfully"
}
```

`display_name` 優先使用客服設定的自訂名稱（`custom_name`）。

---

### GET /api/tags/:id/conversations

獲取帶有此標籤之客戶的對話列表

**認證 (Authentication)**: JWT 必需

**查詢參數**: `page`（預設 1）、`limit`（預設 20，最大 100）

回應 `data` 為 `{ conversations, pagination: { page, limit, total, totalPages } }`，每筆對話含 `id`、`status`、`channel`、`created_at`、`updated_at`、`customer_name`、`customer_avatar`、`customer_platform`、`assigned_at`、`assigned_by`（`TagConversation`）。

---

##  客戶標籤

### PUT /api/customers/:customerId/tags

以新清單取代客戶的全部標籤

**請求體 (Request Body)**:
```json
{ "tagIds": [1, 2, 3] }
```

**回應範例 (Response Example)**:
```json
{
  "success": true,
  "data": { "totalTags": 3 },
  "message": "Successfully set 3 tags for customer"
}
```

`tagIds` 不是陣列，或含不存在/未啟用的標籤時回 `422`。客戶不在呼叫者的團隊範圍內時回 `404`。

---

##  錯誤碼 (Error Codes)

| 情境 | HTTP 狀態碼 | `code` |
|------|------------|--------|
| 缺少名稱、標籤 ID 非正整數、建立時 JSON 格式錯誤 | 400 | VALIDATION_ERROR |
| 未登入或 cookie 無效 | 401 | - |
| 寫入請求缺少或不符的 CSRF token | 403 | - |
| 標籤或客戶不存在 | 404 | NOT_FOUND |
| 建立時名稱重複 | 409 | INTERNAL_ERROR |
| 顏色格式錯誤、更新時名稱重複、`tagIds` 無效 | 422 | VALIDATION_ERROR（位於 `data.code`） |
| 伺服器內部錯誤 | 500 | INTERNAL_ERROR |

### 錯誤回應格式 (Error Response Format)

```json
{
  "success": false,
  "error": "Validation failed",
  "data": {
    "code": "VALIDATION_ERROR",
    "errors": [
      {
        "field": "color",
        "message": "Invalid color format. Use HEX format (e.g., #FF5733 or #F53)"
      }
    ]
  },
  "timestamp": "2025-11-13T10:00:00.000Z",
  "requestId": "req_..."
}
```

---

##  使用範例 (Usage Examples)

### 範例 1: 創建並管理標籤

```javascript
// 寫入請求需帶 cookie 與 CSRF 標頭
const headers = {
  'Content-Type': 'application/json',
  'X-CSRF-Token': csrfToken // 讀自 mcis_csrf cookie
};

// 1. 創建新標籤
const createResponse = await fetch('/api/tags', {
  method: 'POST',
  credentials: 'include',
  headers,
  body: JSON.stringify({
    name: 'urgent',
    color: '#EF4444',
    description: 'Urgent matters'
  })
});
const { data: tag } = await createResponse.json();

// 2. 更新標籤
await fetch(`/api/tags/${tag.id}`, {
  method: 'PUT',
  credentials: 'include',
  headers,
  body: JSON.stringify({
    description: 'Updated description'
  })
});
```

### 範例 2: 獲取標籤統計與客戶列表

```javascript
// 獲取標籤統計
const statsResponse = await fetch('/api/tags/1/stats', { credentials: 'include' });
const { data: stats } = await statsResponse.json();

// 生成使用趨勢圖表
const trendData = stats.usageTrend.map(item => ({
  date: item.date,
  count: item.assignments
}));

// 獲取使用該標籤的客戶列表
const customersResponse = await fetch('/api/tags/1/customers?page=1&limit=50', {
  credentials: 'include'
});
const { data: customerData } = await customersResponse.json();
```

---

##  限制與約束 (Limits & Constraints)

| 項目 | 限制值 | 說明 |
|------|--------|------|
| **標籤名稱** | 不可為空 | 前後空白會被去除 |
| **名稱唯一性** | 啟用中的標籤之間唯一 | 全局檢查，不分團隊 |
| **顏色格式** | `#RGB` 或 `#RRGGBB` | 3 位會展開為 6 位並轉大寫 |
| **客戶列表每頁** | 最多 100 筆 | 預設 50 筆 |
| **對話列表每頁** | 最多 100 筆 | 預設 20 筆 |

---

##  相關文檔 (Related Documentation)

- [API Reference](./API_REFERENCE.md) - 認證、回應格式與模組索引
- [Route Table](./ROUTE_TABLE.md) - 完整端點與驗證要求
- [tags 模組手冊](../../modules/tags.md)
