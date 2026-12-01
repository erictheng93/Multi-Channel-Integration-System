# Durable Objects 與 WebSocket 路徑

> 依 2026-12-01 工作樹中的程式碼撰寫。綁定以 `wrangler.toml` 為準，類別匯出在 `src/index.ts`（經 `src/runtime/durable-objects.ts`）。
> 撰寫時工作樹中 `src/durable-objects/LatestMessageCacheCoordinator.ts`、`src/durable-objects/services/broadcaster-delivery-service.ts`、`src/services/distributed-lock-service.ts` 有另一個 session 尚未提交的修改；下文描述的是工作樹的狀態。

## TL;DR

- `wrangler.toml` 有 **9 個 Durable Object 綁定**。8 個類別在 `src/durable-objects/`，`LockCoordinator` 在 `src/services/distributed-lock-service.ts`。
- 綁定 `DELAYED_MESSAGE_SCHEDULER` 的 `class_name` 是 `DelayedMessageBuffer`，實際類別是 `DelayedMessageScheduler`（`src/index.ts` 以 `DelayedMessageScheduler as DelayedMessageBuffer` 匯出；`DelayedMessageProcessor` 是 v1 遷移留下的另一個別名）。
- 使用 WebSocket hibernation（`acceptWebSocket`）的：`ConversationRoom`、`UserConnection`、`CustomerConversationDO`。
- `LatestMessageCacheCoordinator` 已沒有任何寫入者，見下方說明。
- 所有 alarm 規則見根目錄 `CLAUDE.md` 的「Durable Object Alarms」。

## 綁定總覽

| 綁定 | 類別 | 檔案 | 做什麼 | 誰呼叫 | Alarm | Hibernation |
|------|------|------|--------|--------|-------|-------------|
| `CONVERSATION_ROOM` | `ConversationRoom` | `src/durable-objects/ConversationRoom.ts`（服務拆分在 `services/room-*.ts`、`handlers/room-sharding-handler.ts`） | 每個對話一個實例（`idFromName(conversationId)`）：該對話的 WebSocket 連線、對話內廣播、參與者 | `GET /api/websocket/connect?conversationId=…`；`MessageBroadcaster` 投遞對話事件；`src/services/websocket-access-revocation.ts`（`/evict`） | 有 | 有 |
| `USER_CONNECTION` | `UserConnection` | `src/durable-objects/UserConnection.ts`（另有 `user-connection-state.ts`、`user-connection-security.ts`、`user-subscription-manager.ts`） | 每個使用者一個實例（`idFromName(userId)`）：客服端全域 WebSocket、訂閱、線上狀態；向 `MessageBroadcaster` 註冊連線 | `GET /api/websocket/connect`（無 `conversationId`）；`MessageBroadcaster`（`/batch-events`）；`DurableObjectClient`；`websocket-access-revocation.ts` | 有 | 有 |
| `MESSAGE_BROADCASTER` | `MessageBroadcaster` | `src/durable-objects/MessageBroadcaster.ts`（`services/broadcaster-*.ts`、`handlers/broadcaster-http-handlers.ts`） | 單一全域實例（`idFromName('global')`）：事件佇列，依目標（對話、使用者、團隊、全域）投遞到 `ConversationRoom` / `UserConnection` | `WebSocketBroadcastService`（`src/services/websocket-broadcast-service.ts`，經 `modules/websocket/services/`）；`CustomerMessageDO`；`activity-restore.ts`；`wait-marker.ts`；健康檢查與指標 | 有 | 否（不持有 socket） |
| `DELAYED_MESSAGE_SCHEDULER` | `DelayedMessageBuffer` → `DelayedMessageScheduler` | `src/durable-objects/DelayedMessageScheduler.ts`（`delayed-message/*.ts`） | 撤回窗口（ADR 0003）：每個對話一個實例，存 messageId 與到期時間，到期時呼叫 `MessageDeliveryService.deliver()` | `src/modules/conversations/services/buffered-send-scheduler.ts`（`/schedule`、`/cancel`），由 `CustomerMessageDO` 與 `conversation-messages.ts` 使用 | 有 | 否 |
| `DISTRIBUTED_LOCK` | `LockCoordinator` | `src/services/distributed-lock-service.ts` | 分散式鎖（`/acquire`、`/try-acquire`、`/release`、`/extend`） | 同檔的 `DistributedLockService`；integrations 的 webhook 客戶 / 對話服務、Shopee OAuth 與 token 服務 | 否（過期鎖在 `fetch` 時順便清理） | 否 |
| `LATEST_MESSAGE_COORDINATOR` | `LatestMessageCacheCoordinator` | `src/durable-objects/LatestMessageCacheCoordinator.ts` | 原設計：批次更新「對話最新訊息」KV 快取 | 無寫入者（見下方） | 有程式碼，實際不會被觸發 | 否 |
| `CUSTOMER_CONVERSATION_DO` | `CustomerConversationDO` | `src/durable-objects/CustomerConversationDO.ts` | 每個對話一個實例：客戶對話頁的 WebSocket（`/ws`），推送新訊息與訊息狀態更新 | `GET /api/customer-ws`；`CustomerMessageDO`（`/notify-message`）；`MessageDeliveryService` 與 LINE queue consumer（`/notify-message-updated`）；`message-events.ts`；`websocket-access-revocation.ts`（`/evict`） | 有 | 有 |
| `CUSTOMER_MESSAGE_DO` | `CustomerMessageDO` | `src/durable-objects/CustomerMessageDO.ts` | 每個對話一個實例（`idFromName('conversation-' + id)`）：客服在客戶對話頁讀取 / 送出訊息，寫入 D1，交給撤回窗口或立即投遞，再通知其他 DO | `ALL /api/customer-conversations/:id/messages` | 否 | 否 |
| `RATE_LIMITER` | `RateLimiterDO` | `src/durable-objects/RateLimiterDO.ts` | 滑動視窗限流（SQLite-backed，`new_sqlite_classes`） | `src/middleware/rate-limiter.ts`（登入等，見 `auth-main.ts`）；`src/modules/liff/handlers/liff.ts` | 否 | 否 |

## Alarm 與停止條件

| DO | Alarm 用途 | 何時停止 |
|----|-----------|----------|
| `ConversationRoom` | 取三者最早：訊息歷史延遲寫入、連線 token 到期、每 5 分鐘的存取權重新檢查（`room-storage-service.ts` `scheduleNextAlarm`） | 沒有任何已儲存的期限時 `deleteAlarm()`；最後一個 socket 關閉時清除存取檢查期限。`alarm()` 開頭清掉 `alarmAt` 快取。 |
| `UserConnection` | token 到期與每 5 分鐘存取權重新檢查（`scheduleNextTokenExpiryAlarm`） | 沒有連線帶 token 到期、也沒有存取檢查期限時 `deleteAlarm()`。建構子只依從 hibernation 還原的連線重新推導，沒有連線就刪除。 |
| `MessageBroadcaster` | 清空事件佇列（`broadcaster-delivery-service.ts` `scheduleProcessing` / `drainQueues`） | 只在佇列有事件時設定；失敗事件最多重試 3 次（`retryFailedEvents`），佇列清空後不再設定。 |
| `DelayedMessageScheduler` | 下一則待送訊息的到期時間（`delayed-message/schedule-manager.ts` `updateAlarm`） | 沒有 `pending` 訊息時 `deleteAlarm()`；deliver-by-ref 失敗以 30 秒 × 次數退避，超過 `MAX_RETRY_ATTEMPTS`（3）後移入 DLQ 或標為 failed。 |
| `CustomerConversationDO` | token 到期與存取權重新檢查（`scheduleAlarm`） | 最後一個 socket 關閉後沒有期限即 `deleteAlarm()`；D1 無法回應時以 30/60/120/240 秒退避，達上限後回到 5 分鐘週期。 |
| `LatestMessageCacheCoordinator` | 5 秒批次視窗處理 `/schedule` 排入的更新 | 佇列空就返回；失敗項目重試至 `MAX_RETRY_COUNT`（3）後丟棄，只在佇列仍有項目時以 60 秒重設。實際上沒有呼叫者會排入更新。 |
| `RateLimiterDO` | 不使用 | `alarm()` 是空的，只為了讓舊版本留下的 alarm 觸發一次後結束；`reset`（全部重設）動作會 `deleteAlarm()`。 |
| `LockCoordinator`、`CustomerMessageDO` | 不使用 | — |

## LatestMessageCacheCoordinator 目前沒有寫入者

- 唯一會呼叫它 `/schedule`、`/invalidate` 的程式是 `src/workers/latest-message-worker.ts`（`LatestMessageWorker`、`handleLatestMessageQueue`、`LatestMessageJobQueue`），而這個檔案沒有被任何檔案 import，`wrangler.toml` 也沒有對應的 queue。
- Worker 中其他提到 `LATEST_MESSAGE_COORDINATOR` 的地方只有 `src/modules/websocket/handlers/websocket-health.ts`，在 `GET /api/websocket/metrics`（admin）中回報綁定是否存在。
- 因此這個 DO 不會收到請求，它的 alarm 也不會被設定。綁定與類別仍保留在 `wrangler.toml` 的綁定與遷移中；移除需要新增 `deleted_classes` 遷移，這是另一項工作。
- 工作樹中這個檔案有另一個 session 未提交的修改（`alarm()` 內的重試處理），不影響上述結論。

## 客服端 WebSocket 連線流程

1. 前端 `frontend/src/stores/websocket.ts` 以 `createWebSocketClient()` 建立連線，URL 為 `getWebSocketUrl()` + `/api/websocket/connect`（`frontend/src/services/websocketClient.ts`），不帶 `conversationId`。
2. `GET /api/websocket/connect`（`src/modules/websocket/handlers/websocket-main.ts`）先經 `websocketAuth`（`src/middleware/websocket-auth.ts`）：只從 HttpOnly cookie `mcis_access` 取 access token 並驗證，沒有 cookie 就回 401。
3. 讀取 KV `SESSIONS` 的 `websocket_migration_config`；`enableWebSocket` 為 `false` 時回 503。
4. 要求 `Upgrade: websocket`，並檢查連線上限（每位使用者 10 條，全域 10000 條）。
5. 帶 `conversationId` 時轉發到 `ConversationRoom`（`idFromName(conversationId)`）；否則轉發到 `UserConnection`（`idFromName(userId)`）。轉發時附上 `userId`、`role`、`tokenExp`、`tokenJti`，DO 據此在 token 到期時關閉 socket。目前前端只使用 `UserConnection` 路徑。
6. `UserConnection` 以 `acceptWebSocket` 接受 socket，並向 `MessageBroadcaster` 的 `/register-connection` 註冊。之後各模組透過 `WebSocketBroadcastService` → `MessageBroadcaster` → `UserConnection` 把事件推到前端。

**緊急關閉開關**：`POST /api/websocket/migration-config`（`websocketAuth` + handler 限 admin）可把 `enableWebSocket` 設為 `false`，必須同時帶 `"confirmDisable": true`（`src/modules/websocket/services/migration-config-guard.ts`）。關閉後新的連線回 503，事件廣播也停止（`broadcast-config.ts`、`durable-object-client.ts`）。目前設定由 `GET /api/websocket/migration-status`（需登入）讀取。操作方式見 [`../guides/DEPLOYMENT.md`](../guides/DEPLOYMENT.md#websocket-緊急關閉開關)。

## 客戶對話訊息路徑

1. 客服在客戶對話頁送出或讀取訊息：`ALL /api/customer-conversations/:id/messages`（`src/modules/customer-conversations/handlers/customer-messages.ts`）。handler 取得 token（header 或 cookie；cookie 且非 GET 時檢查 CSRF），以 `verifyConversationAccess` 確認對話可見範圍。
2. 轉發到 `CustomerMessageDO`（`idFromName('conversation-' + id)`），路徑 `/messages`，並以 `X-Authenticated-User-Id` 等 header 帶入已驗證的身分（先刪除請求中同名的 header）。
3. POST 時 `CustomerMessageDO` 寫入 D1。若對象是 LINE 且撤回窗口大於 0，訊息標為 `buffered`，經 `scheduleOrDeliverNow`（`buffered-send-scheduler.ts`）交給 `DelayedMessageScheduler`；否則立即呼叫 `MessageDeliveryService.deliver()`。
4. 接著通知 `CustomerConversationDO` 的 `/notify-message`，推送給開著該對話的 `/api/customer-ws` 連線；再向 `MessageBroadcaster` 的 `/broadcast-global` 送 `new_message`，更新對話列表。
5. 客服撤回（`DELETE /api/conversations/:id/messages/:messageId`）會呼叫 `cancelBufferedDelivery`；撤回窗口到期而未撤回時，`DelayedMessageScheduler` 的 alarm 呼叫 `MessageDeliveryService.deliver()`，投遞狀態變更再經 `/notify-message-updated` 推送。

`GET /api/customer-ws`（`src/modules/customer-conversations/handlers/customer-ws.ts`）是客戶對話頁的 WebSocket：取 query `sessionId` 或 cookie `mcis_access`，檢查 Origin 與對話存取權後轉發到 `CustomerConversationDO`（`idFromName(conversationId)`）的 `/ws`。前端呼叫者是 `frontend/src/services/customerWebSocketManager.ts`。

## 相關文件

- [`../adr/0003-recall-window-delivery-architecture.md`](../adr/0003-recall-window-delivery-architecture.md) — 撤回窗口設計
- [`REALTIME_PRESENCE.md`](REALTIME_PRESENCE.md) — 線上狀態與 WebSocket 指標端點
- [`../modules/websocket.md`](../modules/websocket.md)、[`../modules/customer-conversations.md`](../modules/customer-conversations.md)
- [`../reference/api/ROUTE_TABLE.md`](../reference/api/ROUTE_TABLE.md) — 所有 HTTP 端點
