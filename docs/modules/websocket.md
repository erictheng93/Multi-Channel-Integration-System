# WebSocket 模組 — 即時連線基石

> **位置**: `src/modules/websocket/`  
> **角色**: 整個系統即時通訊的「總機」 — 所有對話、狀態、通知都透過它送達。

---

## 1. 這個模組是什麼？

WebSocket 模組負責建立並維護「客服人員瀏覽器 ↔ Cloudflare Workers」之間的雙向長連線（取代舊版 v3 的 SSE + KV 輪詢方案），並提供事件廣播服務（`services/event-broadcaster.ts`、`message-events.ts`、`conversation-events.ts`、`system-events.ts`）給其他模組使用，以及團隊線上狀態查詢。

簡單說：**沒有它，所有「即時」功能都會退化成需要按 F5 才會更新。**

## 2. 解決什麼問題？

| 痛點（沒有 WebSocket 模組時） | 解決方式 |
|---|---|
| 客戶傳訊息，客服要重新整理才看得到 | 連線建立後，新訊息直接推送 |
| 同事正在打字，自己完全不知道 | 透過 ConversationRoom DO 廣播打字狀態 |
| 換頁就斷線 | UserConnection DO 保留多分頁狀態 |

## 3. 主要功能

- **連線升級**：`GET /api/websocket/connect` 將 HTTP 升級為 WebSocket；帶 `conversationId` 轉發到 `ConversationRoom`，否則轉發到該用戶的 `UserConnection`
- **多分頁同步**：同一帳號開多個分頁，皆能收到同一份事件
- **心跳偵測**：前端每 30 秒一次（`frontend/src/services/websocketClient.ts`），無回應自動重連
- **連線數限制**：單一用戶上限 10 條，另有全域上限（`DEFAULT_CONFIG`，`handlers/websocket-main.ts`）
- **健康與指標**：`/api/websocket/health` `/readiness` `/liveness`（公開），`/metrics` `/metrics/history` `/health-detail`（admin）
- **批次訊息**：`services/batch-queue-manager.ts` 以 300ms 視窗合併最多 50 個事件
- **團隊線上狀態**：`GET /api/team/presence`

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `WebSocketMonitoring.vue` | 即時監控儀表板 |
| 所有對話頁面 | 隱式使用，透過 `useWebSocket()` composable |

## 5. 主要 API 端點

| 方法 | 路徑 | 驗證 | 用途 |
|---|---|---|---|
| GET | `/api/websocket/connect` | JWT（`websocketAuth`，cookie access token） | 建立 WebSocket 連線（HTTP Upgrade） |
| POST | `/api/websocket/migration-config` | JWT（`websocketAuth`）+ handler 限 admin | 更新遷移設定 |
| GET | `/api/websocket/health` | 公開 | 健康檢查 |
| GET | `/api/websocket/readiness` | 公開 | readiness 探針 |
| GET | `/api/websocket/liveness` | 公開 | liveness 探針 |
| GET | `/api/websocket/migration-status` | JWT | 遷移狀態 |
| GET | `/api/websocket/metrics` | admin | 即時指標 |
| GET | `/api/websocket/metrics/history` | admin | 指標歷史 |
| GET | `/api/websocket/health-detail` | admin | 詳細健康（含各 DO 綁定） |
| GET | `/api/team/presence` | JWT | 團隊線上狀態 |

## 6. 涉及的 Durable Objects

- **`UserConnection`** — 每位用戶一個實例，保存其所有分頁的訂閱狀態
- **`ConversationRoom`** — 每個對話一個實例，管理該對話的成員、打字、線上狀態
- **`MessageBroadcaster`** — 全域單例（`idFromName('global')`），跨房間事件分發中心；也提供 `/metrics` 的即時指標

## 7. 邊界案例與小細節

- **連線升級先註冊**：`/api/websocket` 在 `src/routes/pre-registry-routes.ts` 註冊（早於統一路由系統）；handler 驗證後把原始升級請求轉發給目標 DO
- **失效模式為 fail-closed**：連線數檢查拋錯時拒絕新連線（避免雪崩）
- **批次視窗會延後事件**：低優先級事件會被批次延遲最多 300ms；高優先級事件立即送出

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 連線一建立就斷 | 檢查 `wrangler.toml` 的 DO 綁定是否正確、JWT 是否過期 |
| 訊息延遲變高 | 看 `/api/websocket/metrics`（admin） |
| 達到連線上限（429） | 確認用戶是否真的開了 10+ 分頁；上限在 `handlers/websocket-main.ts` 的 `DEFAULT_CONFIG` |

---

**相關模組**：[customer-conversations](./customer-conversations.md)（單一對話的客戶訊息連線）、[notifications](./notifications.md)（通知遞送）
