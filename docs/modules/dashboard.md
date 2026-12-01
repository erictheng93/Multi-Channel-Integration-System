# Dashboard 模組 — 儀表板統計

> **位置**: `src/modules/dashboard/`  
> **角色**: 儀表板的今日摘要與訊息量統計，以及「待回覆」判定的共用定義。

---

## 1. 這個模組是什麼？

Dashboard 模組提供 `handlers/dashboard-main.ts` 的兩個端點，以及幾個被其他模組共用的服務：

- `dashboard-service.ts`：今日摘要與每日訊息量的計算（Asia/Taipei 日界）。
- `message-rollup-service.ts`：`message_daily_stats` 彙總表（migration 0069）的寫入與讀取。
- `waiting-service.ts`、`stale-waiting-service.ts`、`awaiting-rules.ts`、`awaiting-service.ts`：「待回覆」與「逾期待回覆」的定義、查詢與每晚自我修復。
- `kv-cache.ts`：KV 讀穿快取（摘要 60 秒、訊息量 300 秒）。

兩個端點都依呼叫者的對話可見範圍計算（`src/services/conversation-visibility.ts`），快取 key 以可見範圍區分，所以同團隊的客服共用同一份結果。

## 2. 解決什麼問題？

| 場景 | Dashboard 模組做什麼 |
|---|---|
| 客服 / 主管想看今天的工作量 | `GET /api/dashboard/summary`：客戶訊息數、結案數（皆與昨天同時段比較）、未結案對話數、待回覆、逾期待回覆、首次回應時間 |
| 想看一段期間的訊息趨勢 | `GET /api/dashboard/message-volume?days=7\|30\|90`：每日客戶訊息量（LINE / Facebook / 其他），附前一段期間比較 |
| 對話列表需要「待回覆」排序與數字 | `conversations` 模組的 `GET /api/conversations/waiting` 等查詢共用本模組的 `waiting-service.ts`、`stale-waiting-service.ts` |

## 3. 主要功能

- **今日 vs 昨日同時段**：「昨日同時段」是昨天 00:00（台北）到「現在減 24 小時」，避免早上的數字拿去和整天比較。
- **待回覆**：未結案、且客戶在最後一則被平台接受的人工回覆之後還有訊息的對話；只計算 `WAITING_WINDOW_DAYS`（7 天，`shared/api-contracts/dashboard.ts`）內開始的等待，更早的列為逾期待回覆。貼圖或「謝謝 / 收到」這類結語在已有人工回覆後不會開始新的等待（`awaiting-rules.ts`）。
- **訊息量彙總**：客戶訊息數來自 `message_daily_stats` 彙總，加上彙總浮水印之後的即時差額，查詢量不隨歷史資料成長。
- **排程**（`src/runtime/worker-handlers.ts`）：每 5 分鐘的 cron 執行 `aggregateMessageRollup`；每晚 UTC 18:00（台北 02:00）的 cron 執行 `healRecentMessageRollup` 與 `healAwaitingSince`，重算最近資料以修正遺漏。

## 4. 操作介面入口

- `/dashboard`（`frontend/src/views/Dashboard.vue`，經 `frontend/src/composables/dashboard/useDashboardOverview.ts`）
- 訊息量圖表：`frontend/src/components/dashboard/MessageVolumeChart.vue`
- 前端 API：`frontend/src/api/dashboard.ts`（`dashboardContracts`，定義在 `shared/api-contracts/dashboard.ts`）

## 5. 主要 API 端點

| 方法 | 路徑 | 驗證 | 用途 |
|---|---|---|---|
| GET | `/api/dashboard/summary` | JWT（依對話可見範圍） | 儀表板摘要（KV 快取 60 秒） |
| GET | `/api/dashboard/message-volume` | JWT（依對話可見範圍） | 每日訊息量（`days` 為 7、30 或 90） |

## 6. 涉及的 Durable Objects

**不使用 DO**。資料來自 D1，快取在 KV `CACHE`；排程工作由 cron trigger 執行，不使用 DO alarm。

## 7. 邊界案例與小細節

- **`days` 只接受 7、30、90**：省略時為 7，其他值回 400。
- **快取期間**：KV 的 `expirationTtl` 最短 60 秒，所以摘要最多延遲 60 秒、訊息量最多 300 秒。KV 失敗時直接計算，不會讓端點失敗。
- **撤回窗口中的訊息不算回覆**：仍在撤回窗口、送出失敗、已撤回或群發的客服訊息都不會結束等待。
- **自動回覆不結束等待**：`sender_type = 'system'` 的訊息不算人工回覆。
- **改變「待回覆」規則需要新的 migration**：判定也實作在 D1 trigger 中（0072、0076），只改程式碼不會生效。

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 數字比對話列表慢一點才更新 | KV 快取（摘要 60 秒、訊息量 300 秒） |
| 今日客戶訊息數暫時偏低 | 彙總每 5 分鐘執行，並保留 1 分鐘延遲（`ROLLUP_LAG_MS`）；浮水印之後的訊息以即時差額補上 |
| 某對話顯示待回覆但已有人回覆 | 確認該回覆是否已被平台接受（`is_sent = 1`）且未撤回；每晚的 `healAwaitingSince` 會修正 `awaiting_since` 的不一致 |

---

**相關模組**：[conversations](./conversations.md)、[system](./system.md)
