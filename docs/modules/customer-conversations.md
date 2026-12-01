# Customer-Conversations 模組 — 客戶對話訊息與即時連線

> **位置**: `src/modules/customer-conversations/`  
> **角色**: 客服後台讀寫「客戶對話」訊息與訂閱即時更新的入口，轉發到專屬 Durable Objects（區別於後台全域事件用的 [websocket](./websocket.md)）。

---

## 1. 這個模組是什麼？

這是個「橋接層」：前端（`useCustomerMessages.ts`、`useMessageSending.ts`、`customerWebSocketManager.ts`）對單一對話的訊息讀取、送出與 WebSocket 訂閱，經此模組驗證身分與對話可見範圍後，導向專屬的 Durable Objects（`CustomerMessageDO` / `CustomerConversationDO`）。

## 2. 解決什麼問題？

| 場景 | 模組做什麼 |
|---|---|
| 客服打開一個對話 | `GET /api/customer-conversations/:id/messages` 取訊息（轉發給 `CustomerMessageDO`） |
| 客服送出回覆 | `POST /api/customer-conversations/:id/messages` |
| 客服要知道還能不能用免費的 LINE Reply API | `GET /api/customer-conversations/:id/reply-window` |
| 對話畫面要即時更新 | `GET /api/customer-ws` 升級為 WebSocket，連到 `CustomerConversationDO` |

## 3. 主要功能

- **訊息讀取與送出**：`ALL /:id/messages`（GET / POST）轉發至 `CustomerMessageDO`
- **回覆窗口查詢**：依 `conversations.line_reply_token_received_at`、`LINE_REPLY_TOKEN_SAFE_WINDOW_MS` 與撤回窗口秒數計算 `expiresAt`
- **WebSocket 升級**：檢查 Origin（同 `/api/websocket/connect` 的政策）與對話存取權

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `frontend/src/composables/useCustomerMessages.ts` | 讀取訊息 |
| `frontend/src/composables/message-input/useMessageSending.ts` | 送出訊息 |
| `frontend/src/composables/useReplyWindow.ts` | 回覆窗口 |
| `frontend/src/services/customerWebSocketManager.ts` | WebSocket 連線 |

## 5. 主要 API 端點

| 方法 | 路徑 | 驗證 | 用途 |
|---|---|---|---|
| ALL（GET / POST） | `/api/customer-conversations/:id/messages` | JWT（header 或 cookie；cookie 時 POST 需 CSRF）+ 對話可見範圍 | 讀取 / 送出訊息 |
| GET | `/api/customer-conversations/:id/reply-window` | JWT + 對話可見範圍 | LINE Reply API 可用窗口 |
| GET | `/api/customer-ws` | JWT（query `sessionId` 或 access cookie）+ Origin 檢查 + 對話可見範圍 | WebSocket 升級（query: `conversationId`） |

## 6. 涉及的 Durable Objects

- **`CustomerConversationDO`** — `idFromName(conversationId)`，管理對話的 WebSocket 連線並廣播訊息
- **`CustomerMessageDO`** — 以 `conversation-<conversationId>` 為名（`idFromName`），訊息讀寫與內容驗證

## 7. 邊界案例與小細節

- **token 名稱叫 sessionId，實際是 JWT access token**：由 `utils/conversation-auth.ts` 的 `verifyConversationAccess()` 驗證並檢查對話可見範圍
- **Body 必須先讀**：傳入 DO 前要先消費 request body，避免 "body already consumed" 錯誤
- **轉發前剝除外部 `X-Authenticated-*` header**：只由 Worker 驗證後重新設定
- **與舊路徑重疊**：`/api/conversations/:id/messages` 系列端點（conversations 模組）功能重疊，仍有少量呼叫

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| WebSocket 一直握手失敗 | access token 是否仍有效、conversationId 是否正確、Origin 是否在允許清單 |
| 送出訊息回 403 | cookie 驗證時缺 `X-CSRF-Token`，或對話不在可見範圍 |

---

**相關模組**：[messaging](./messaging.md)、[file-management](./file-management.md)、[websocket](./websocket.md)
