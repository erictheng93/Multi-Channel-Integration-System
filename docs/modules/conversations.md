# Conversations 模組 — 對話總調度

> **位置**: `src/modules/conversations/`  
> **角色**: 整個系統的「工單」中樞 — 客服每天最常打開的就是這個。

---

## 1. 這個模組是什麼？

每一個客戶傳來的訊息流，都會在系統裡形成一個「對話」（conversation）。Conversations 模組負責：建立對話、追蹤狀態、指派團隊、轉移、加標籤、查訊息。它是客服日常作業的主幹。

## 2. 解決什麼問題？

| 場景 | Conversations 模組做什麼 |
|---|---|
| 客戶從 LINE 來訊 | 自動建立對話，初始狀態 `active` |
| 主管想把對話分給 A 組 | `POST /:id/assign` 指派到團隊 |
| A 組做不下去要轉給 B 組 | `POST /:id/transfer` 並記錄轉移歷史 |
| 客服想批次處理 50 個對話 | `POST /bulk` 一次指派、結案 / 重開、設優先級或加減標籤 |
| 想搜「上週討論退貨的對話」 | `GET /` 帶 `search=退貨` 參數 |
| 想知道哪些對話還沒回 | 未讀徽章 — 每位客服各自獨立（見第 7 節） |

## 3. 主要功能

- **狀態流轉**：`active` / `assigned` / `pending` / `in-progress` / `waiting` / `closed`（`closed` 在客戶下一則來訊時自動重開）
- **團隊指派**：v4 起只支援團隊指派，個人指派已移除
- **對話轉移**：自動寫入 `conversationTransfers` 表，可追溯
- **標籤管理**：透過 `POST /bulk` 的 `add_tags` / `remove_tags`
- **批次操作**：`assign` / `close` / `reopen` / `set_priority` / `add_tags` / `remove_tags`，含權限預檢
- **結案 / 重開**：`POST /:id/close`、`POST /:id/reopen`
- **訊息**：列表、發送（含撤回窗口緩衝）、搜尋、編輯、收回、附件上傳
- **優先級**：low / normal / high / urgent
- **已讀 / 未讀**：每位客服各自獨立，互不連動（Migration 0060）

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `ConversationList.vue` | 主列表（搜尋、篩選、快取命中率） |
| `ConversationsTable.vue` | 表格視圖（批次選取） |
| `ConversationDetail.vue` | 單一對話詳細頁（訊息串、撤回） |

## 5. 主要 API 端點

全部需 JWT，並依對話可見範圍過濾（`src/services/conversation-visibility.ts`）。

| 方法 | 路徑 | 用途 / 額外權限 |
|---|---|---|
| GET | `/api/conversations` | 列表 + 篩選 + 分頁 |
| GET | `/api/conversations/stats` | 統計 |
| GET | `/api/conversations/waiting` | 等待回覆清單 |
| GET | `/api/conversations/:id` | 詳細（`conversation.view`） |
| POST | `/api/conversations/bulk` | 批次操作（`assign` 需 `conversation.assign`） |
| POST | `/api/conversations/:id/assign` | 指派團隊（`conversation.assign`，實際僅 admin） |
| POST | `/api/conversations/:id/unassign` | 取消指派（同上） |
| POST | `/api/conversations/:id/transfer` | 跨團隊轉移（同上） |
| POST | `/api/conversations/:id/close` | 結案 |
| POST | `/api/conversations/:id/reopen` | 重開 |
| PUT | `/api/conversations/:id/read` | 標示已讀（只影響自己） |
| PUT | `/api/conversations/:id/unread` | 標示未讀（只影響自己） |
| POST | `/api/conversations/:id/attachments` | 上傳附件 |
| GET | `/api/conversations/:id/messages` | 訊息列表 |
| POST | `/api/conversations/:id/messages` | 發送訊息（`message.send`） |
| GET | `/api/conversations/:id/messages/search` | 對話內搜尋 |
| GET | `/api/conversations/:id/messages/:messageId` | 單則訊息 |
| PUT | `/api/conversations/:id/messages/:messageId` | 編輯（寄件者或 admin） |
| DELETE | `/api/conversations/:id/messages/:messageId` | 收回（寄件者或 admin） |
| PUT | `/api/conversations/:id/messages/read` | 全部標已讀 |
| PUT | `/api/conversations/:id/messages/:messageId/read` | 單則標已讀 |

## 6. 涉及的 Durable Objects

- **`DelayedMessageBuffer`**（綁定 `DELAYED_MESSAGE_SCHEDULER`）— 撤回窗口：`services/buffered-send-scheduler.ts` 把 buffered 訊息交給它，窗口到期由 alarm 回呼 `MessageDeliveryService.deliver()`
- **`CustomerConversationDO`** — `services/message-delivery-service.ts` 推送訊息狀態更新給客戶端聊天連線
- 即時事件（`ConversationRoom` / `UserConnection` / `MessageBroadcaster`）經 websocket 模組的事件廣播服務送出，本模組不直接呼叫

對話列表直接查 D1；`LatestMessageCacheCoordinator` 已不再被寫入。

## 7. 已讀 / 未讀機制

未讀數不是存起來的欄位，是每次查詢即時算出來的：

```
未讀 = 「客戶訊息」中，時間晚於 MAX( 最後一則客服回覆, 我自己的 last_read_at ) 的則數
       若我自己設過「手動未讀」旗標，下限拉到 1
```

這個 `MAX` 的兩半，範圍刻意不同（決策 A-1，見 [ADR 0004](../adr/0004-per-agent-conversation-read-state.md)）：

| 項目 | 意義 | 範圍 |
|---|---|---|
| 最後一則客服回覆 | 「這則客訴有人處理了」 | **全團隊共用** — 任何人回覆，所有人的未讀一起降 |
| 我的 `last_read_at` | 「我本人看過了」 | **個人獨立** — 我點開不影響別人 |
| 我的 `marked_unread_at` | 「我要把它留著待辦」 | **個人獨立** — 我標記不會在別人身上跳紅點 |

狀態存在 `conversation_read_states` 表，主鍵 `(agent_id, conversation_id)`，稀疏儲存：
某位客服沒讀過的對話就沒有那一列，沒有列 = 從未讀取。

**實際效果範例**（同一則對話、同一時刻，三位客服看到三種數字）：

| 客服 | 行為 | 看到的未讀 |
|---|---|---|
| A | 04:02 讀過，之後客戶又來訊 | 1 |
| B | 04:04 讀過（在該則客戶訊息之後） | 0 |
| C | 從未讀過，且被標記為未讀 | 1 |

> `conversations.last_read_at` / `marked_unread_at` 兩個舊欄位仍存在但**已停用**，
> 保留純粹是為了保有一鍵回滾的能力，預計觀察期後移除。不要再寫入或讀取它們。

## 8. 邊界案例與小細節

- **沒有刪除**：對話不能刪除（issue #24），`conversations.deleted_at` 永遠為 NULL
- **批次權限**：只要有一筆對話不在可見範圍，整批回 403
- **轉移原因為選用**：但建議填寫，方便日後稽核
- **訊息計數用子查詢**：避免 N+1 query 性能問題

## 9. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 批次操作回 403 | 批次中有對話不在你的可見範圍 |
| 轉移後對話不見 | 確認接收團隊的 `allowedTeamIds` 是否包含當前用戶 |

---

**相關模組**：[messaging](./messaging.md)（訊息本體）、[teams](./teams.md)（指派目標）、[tags](./tags.md)（分類）、[customer](./customer.md)（對話對象）
