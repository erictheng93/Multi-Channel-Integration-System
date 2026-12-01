# Queue 模組 — LINE Message Queue consumer

> **位置**: `src/modules/queue/`  
> **架構**: Cloudflare Queues（`LINE_MESSAGE_QUEUE`，DLQ `LINE_MESSAGE_DLQ`）  
> **角色**: 把 webhook 進線處理與媒體下載從 HTTP 請求生命週期解耦，讓 webhook 能立刻回應平台。

---

## 1. 這個模組是什麼？

`handlers/line-message-queue.ts` 是 `line-message-queue` 的 consumer（由 `src/runtime/worker-handlers.ts` 的 `queue()` 呼叫）。LINE / Shopee webhook 收到事件後把事件丟進佇列並立即回 200，實際處理（建客戶、建對話、存訊息、下載媒體）在背景進行，失敗自動重試，超過次數進 DLQ。

## 2. 解決什麼問題？

| 場景 | Queue 模組做什麼 |
|---|---|
| LINE 推送大量 webhook 事件 | webhook 只負責 `sendBatch` 入列，consumer 逐則處理 |
| 客戶傳圖片 / 影片 | 每個檔案一則 `media_processing` 訊息：向 LINE 下載 → 上傳 R2 → 寫 `file_attachments` → 通知前端 |
| 處理途中 D1 或 LINE 暫時失敗 | `message.retry()`，最多 3 次後進 `line-message-dlq` |

## 3. 主要功能

- **依 `type` 路由**：`line_webhook_event` → `processWebhookEvent()`（message / follow / unfollow）；`shopee_webhook_event` → `processShopeePush()`；`media_processing` → `processMediaMessage()`；`health_probe`（`/api/health/system` 的入列探測）直接 ack；其他（無 type）走舊的出站訊息路徑 `processMessage()`
- **出站批次**：出站路徑每次 LINE 呼叫 ≤ 5 則，分批間隔 100ms
- **媒體處理後通知**：廣播 `message_updated` 給後台，並直接通知 `CustomerConversationDO`
- **逐則 try/catch**：單則失敗只 retry 該則，不影響整批

## 4. 操作介面入口

無前端介面。

## 5. 主要 API 端點

無 HTTP 端點。入列點：`src/modules/integrations/handlers/webhook.ts`（LINE 事件、Shopee 推送）與 `line-message-handler.ts`（媒體處理）。

## 6. 涉及的 Durable Objects 與 Queue

- **`LINE_MESSAGE_QUEUE`**（Cloudflare Queue 綁定）— consumer 設定 `max_batch_size = 10`、`max_batch_timeout = 1`、`max_retries = 3`、`dead_letter_queue = "line-message-dlq"`（`wrangler.toml`）
- **`CustomerConversationDO`** — 媒體處理完成後直接通知對話詳情頁

## 7. 邊界案例與小細節

- **訊息 ack 規則**：成功才 `message.ack()`，失敗 `message.retry()`
- **`enqueueLineMessage()` 目前沒有呼叫者**：出站訊息由 conversations 模組的 `MessageDeliveryService` 直接送出，不經佇列
- **`max_batch_timeout = 1`**：webhook 事件經此佇列進線，等待越久客服越晚看到訊息

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 客戶訊息很晚才出現 | 用 `wrangler tail` 看 consumer 是否持續 retry |
| 圖片一直顯示不出來 | 查 `media_processing` 是否失敗進了 DLQ |

---

**相關模組**：[integrations](./integrations.md)（webhook 入列）、[conversations](./conversations.md)（出站遞送）
