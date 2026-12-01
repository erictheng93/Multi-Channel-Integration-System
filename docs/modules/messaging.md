# Messaging 模組 — 訊息匯出與撤回服務

> **位置**: `src/modules/messaging/`  
> **角色**: 訊息匯出端點，以及其他模組共用的訊息撤回服務與驗證中介層。

---

## 1. 這個模組是什麼？

訊息與對話是兩個不同抽象層 —— 對話是「容器」，訊息是「內容」。訊息的日常 HTTP 操作（列表、發送、搜尋、編輯、收回）由 [conversations](./conversations.md) 模組的 `/api/conversations/:id/messages` 系列端點提供；Messaging 模組本身只掛載匯出端點（`/api/messages/export` 與其 `/agents`、`/count` 子路徑），並提供：

- `services/message-recall-service.ts`（`MessageRecallService`）— 撤回邏輯，被 `conversations/handlers/conversation-messages.ts` 使用
- `middleware/message-validation.ts` — 訊息請求驗證
- `types/message-types.ts` — 訊息相關型別

## 2. 解決什麼問題？

| 場景 | Messaging 模組做什麼 |
|---|---|
| 客服打錯字想撤回 | `MessageRecallService` 在 `recallDeadline` 前可撤回（由 `DELETE /api/conversations/:id/messages/:messageId` 呼叫） |
| 主管要月底匯出對話紀錄 | `GET /api/messages/export` 輸出 JSON / CSV / TXT |

## 3. 主要功能

- **訊息撤回**：軟刪除（`isRecalled=true` + `recalledAt`），寫入 `message_recall_logs`；超過 `recallDeadline` 回 "Recall deadline exceeded"
- **撤回窗口**：系統設定 `advanced.recallWindowSeconds`（0 / 5 / 10 / 15 / 30 / 60 / 120 / 300 秒，0 = 關閉），讀取邏輯在 `src/services/recall-window-config.ts`
- **匯出**：`format=json|csv|txt`，依對話可見範圍過濾，上限 `BULK_OPERATION_LIMITS.EXPORT_MAX_RECORDS`（5000）筆

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `ConversationDetail.vue` | 撤回（經 conversations 端點） |
| `ExportDialog.vue` / `DataExport.vue` | 匯出 |
| API clients | `frontend/src/api/export.ts` |

## 5. 主要 API 端點

| 方法 | 路徑 | 驗證 | 用途 |
|---|---|---|---|
| GET | `/api/messages/export/agents` | JWT | 匯出篩選用的客服列表 |
| GET | `/api/messages/export/count` | JWT（依對話可見範圍） | 預估匯出筆數 |
| GET | `/api/messages/export` | JWT（依對話可見範圍） | 匯出（JSON / CSV / TXT） |

## 6. 涉及的 Durable Objects

**不直接使用 DO**。撤回窗口的延遲送出由 conversations 模組交給 `DelayedMessageBuffer`（見 [conversations](./conversations.md)）。

## 7. 邊界案例與小細節

- **撤回是軟刪除**：訊息留著但 `isRecalled=true`
- **撤回有 deadline**：超時呼叫會回 "Recall deadline exceeded"；buffered（尚未送出）訊息由 DO 判定 deadline
- **LINE 不支援收回已送達訊息**：handler 會在上游拒絕

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 撤回失敗 | 看是否超過 deadline；前端要顯示倒數 |
| 匯出筆數被截斷 | 超過 5000 筆上限，縮小日期範圍 |

---

**相關模組**：[conversations](./conversations.md)、[file-management](./file-management.md)
