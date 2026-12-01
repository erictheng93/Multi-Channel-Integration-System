# Customer 模組 — 客戶資料與身分整合

> **位置**: `src/modules/customer/`  
> **角色**: 客戶（end user）的單一資料來源，跨平台聚合身分與歷史。

---

## 1. 這個模組是什麼？

每一位透過 LINE / Facebook / 網頁聊天進入系統的客戶，都需要一個資料檔。Customer 模組負責查詢、更新這些資料，並提供標籤與歷史對話聚合（客戶本身由 webhook 進線時建立，見 [integrations](./integrations.md)）。

## 2. 解決什麼問題？

| 場景 | Customer 模組做什麼 |
|---|---|
| 同一個 LINE 用戶第二次來 | 透過 `(platform, platformUserId)` 認出舊客 |
| 想標記 VIP 客戶 | `PUT /api/customers/:customerId/tags` 設定標籤 |
| 客服想看客戶過去的對話 | `GET /api/customers/:customerId` 回傳客戶與可見的對話 |
| 客服想替客戶取個好認的名字 | `PATCH /api/customers/:customerId` 設定暱稱（不動平台原名 `display_name`） |

## 3. 主要功能

- **跨平台身分**：以 `(platform, platformUserId)` 為複合鍵唯一識別
- **完整資料儲存**：暱稱、頭像、Email、電話、自訂 metadata（JSON）
- **標籤系統整合**：列出 / 整批取代客戶標籤
- **來源團隊追蹤**：`sourceTeamId` 記錄首次接觸的團隊，也決定非 admin 能看到哪些客戶（`sourceTeamId` 在自己的 `allowedTeamIds` 內，或為 null 的共用池）

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `CustomerTags.vue` | 客戶標籤管理 |
| `ConversationList.vue` | 對話列表中顯示客戶名稱 |
| `Dashboard.vue` | 客戶統計摘要 |

## 5. 主要 API 端點

| 方法 | 路徑 | 驗證 | 用途 |
|---|---|---|---|
| GET | `/api/customers` | JWT（結果依團隊範圍過濾） | 列表（無查詢篩選參數） |
| GET | `/api/customers/:customerId` | JWT（不可見回 404） | 詳細（含可見的對話） |
| PATCH | `/api/customers/:customerId` | JWT（handler `canEditCustomerName`） | 設定暱稱 |
| GET | `/api/customers/:customerId/tags` | JWT + 客戶團隊範圍 | 列出標籤 |
| PUT | `/api/customers/:customerId/tags` | JWT + 客戶團隊範圍 | 取代所有標籤 |
| GET | `/api/customers/tags/available` | JWT | 可用標籤清單（含 conversationCount） |

## 6. 涉及的 Durable Objects

純 D1 資料庫，**不直接使用 DO**。對話相關更新可能間接觸發 `MessageBroadcaster`。

## 7. 邊界案例與小細節

- **平台身分獨立**：同一人若同時有 LINE 與 Facebook 帳號，會被視為「兩個客戶」（這是設計，不是 bug）
- **沒有刪除端點**：客戶資料完整保留
- **metadata 是 JSON 欄位**：可塞平台原生 profile（如 LINE 完整 profile）
- **標籤是全域的**：不存在「某客戶獨有的標籤」

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 同個人出現兩次 | 確認是否 LINE/FB 雙平台；目前無自動合併 |
| 標籤計數不準 | `getAvailableTags` 有 `conversationCount` 子查詢，確認 SQL 正確 |
| 找不到客戶 | 確認 `platformUserId` 大小寫與 LINE 原值一致 |

---

**相關模組**：[customer-conversations](./customer-conversations.md)（客戶端聊天）、[tags](./tags.md)、[conversations](./conversations.md)
