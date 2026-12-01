# Notifications 模組 — 多渠道通知中心

> **位置**: `src/modules/notifications/`  
> **角色**: 把「值得用戶知道的事」打包成通知，存入 D1 並經 WebSocket 即時送達。

---

## 1. 這個模組是什麼？

當系統發生事件（新訊息、對話被指派、新客戶加好友等），伺服器端的觸發器（`src/utils/notification-trigger.ts`）建立通知；通知模組提供讀取、標記已讀、刪除與個人通知設定的 API。它讓客服不需要一直盯著對話列表也能知道「該處理新事情了」。

## 2. 解決什麼問題？

| 場景 | 通知模組做什麼 |
|---|---|
| 客戶傳新訊息給某客服 | 該客服收到 `new_message` 通知（WebSocket 即時） |
| 主管把對話指派給小李 | 小李即刻收到 `conversation_assigned` |
| 客服不想收某類通知 | `PUT /api/notifications/settings` 調整個人設定 |
| 客服漏看通知 | 未讀紅點顯示在系統右上角，可一鍵全部標記已讀 |

## 3. 主要功能

- **遞送**：WebSocket 即時遞送經 `WebSocketBroadcastService`；`adapters/email-adapter.ts` 與 `push-adapter.ts` 仍是模擬實作，不會真的寄出
- **通知類型**：`new_message` / `conversation_assigned` / `conversation_transferred` / `mention` / `system` / `customer_responded` / `task_reminder` / `agent_removed_from_team` / `customer_followed` / `new_conversation`
  - 註：`priority_changed` 已於 2026-08-04 移除——其觸發器沒有任何呼叫點，生產環境也沒有任何一筆該類型的資料
- **優先級**：`priority` 欄位隨通知儲存
- **未讀計數**：`GET /unread-count`，紅點 badge 直接綁定
- **全部已讀**：`PUT /mark-all-read`
- **個人設定**：`GET` / `PUT /settings`

## 4. 操作介面入口

| 介面 | 看到什麼 |
|---|---|
| `NotificationList.vue` | 完整通知列表，可篩選類型、已讀狀態 |
| AppLayout 右上角鈴鐺 | 未讀計數紅點 + 下拉最近 N 筆 |
| `composables/notification/useNotificationSettings.ts` | 個人通知設定 |

## 5. 主要 API 端點

全部需 JWT，只作用於自己的通知。沒有建立通知的 HTTP 端點。

| 方法 | 路徑 | 用途 |
|---|---|---|
| GET | `/api/notifications` | 列表（含篩選、分頁） |
| GET | `/api/notifications/recent` | 最近 N 筆 |
| GET | `/api/notifications/unread-count` | 未讀計數 |
| GET | `/api/notifications/stats` | 未讀計數、類型分布 |
| GET | `/api/notifications/settings` | 取個人通知設定 |
| PUT | `/api/notifications/settings` | 更新個人通知設定 |
| PUT | `/api/notifications/:id/read` | 標記已讀 |
| PUT | `/api/notifications/mark-all-read` | 全部已讀 |
| DELETE | `/api/notifications/:id` | 刪除 |

## 6. 涉及的 Durable Objects

**不直接呼叫 DO**。即時遞送由 websocket 模組的 `WebSocketBroadcastService` 處理（`adapters/websocket-adapter.ts` 僅為相容保留）。

## 7. 邊界案例與小細節

- **沒有 KV 快取**：讀取直接查 D1（舊的 KV 快取從未正確失效，已移除），標記已讀立即反映
- **Email / Push 未接上真實服務**：adapter 內是模擬實作
- **過期清理**：已過期且超過 30 天的通知由每晚 cron（`src/runtime/worker-handlers.ts`）刪除，每次最多 5000 筆；過期通知在讀取時本來就會被隱藏

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 鈴鐺紅點數字不準 | 重新呼叫 `/unread-count`；確認 WebSocket 連線在線 |
| Email 沒收到 | 預期行為：Email adapter 是模擬實作 |

---

**相關模組**：[websocket](./websocket.md)（即時遞送）、[activities](./activities.md)（操作日誌）
