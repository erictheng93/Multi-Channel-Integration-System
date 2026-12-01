# 模組手冊索引 (Module Manuals Index)

> `src/modules/` 下全部 21 個後端模組的使用者導向手冊。每份手冊以「這個模組做什麼」「解決什麼問題」「主要功能」「UI 入口」「API 端點」「DO 觸點」「邊界案例」「常見疑難」八節撰寫。

**最後更新**: 2026-12-01

---

## 一、對話與訊息核心

| 模組 | 一句話定位 |
|------|------------|
| [conversations](./conversations.md) | 對話總調度（指派、狀態、轉移、批次） |
| [messaging](./messaging.md) | 訊息匯出與共用撤回服務 |
| [customer-conversations](./customer-conversations.md) | 客戶對話訊息讀寫與 WebSocket 橋接 |

## 二、客戶與標籤

| 模組 | 一句話定位 |
|------|------------|
| [customer](./customer.md) | 客戶身分整合（跨平台聚合） |
| [tags](./tags.md) | 對話與客戶分類標籤 |
| [auto-reply](./auto-reply.md) | 規則型自動回覆（含營業時間） |
| [broadcast](./broadcast.md) | 標籤精準群發（LINE，Phase 1） |

## 三、認證與團隊

| 模組 | 一句話定位 |
|------|------------|
| [auth](./auth.md) | JWT 認證、密碼策略、多團隊編碼 |
| [teams](./teams.md) | 團隊 / 成員帳號 / LIFF QR Code |

## 四、渠道整合

| 模組 | 一句話定位 |
|------|------------|
| [integrations](./integrations.md) | LINE / FB / Shopee 憑證、健康與 webhook |
| [liff](./liff.md) | LINE LIFF QR 團隊綁定 |

## 五、即時通訊

| 模組 | 一句話定位 |
|------|------------|
| [websocket](./websocket.md) | WebSocket 連線、事件廣播與線上狀態 |
| [notifications](./notifications.md) | 多渠道通知中心 |

## 六、系統與營運

| 模組 | 一句話定位 |
|------|------------|
| [system](./system.md) | 健康檢查、KPI 統計與系統設定 |
| [dashboard](./dashboard.md) | 儀表板摘要、訊息量與「待回覆」定義 |
| [monitoring](./monitoring.md) | 公開存活檢查（斷路器狀態） |
| [reports](./reports.md) | 報表引擎（3 種類型可實際產出） |
| [activities](./activities.md) | 全系統稽核日誌 |
| [queue](./queue.md) | LINE Message Queue consumer（webhook 進線、媒體處理） |
| [file-management](./file-management.md) | R2 檔案上傳、簽章下載與 LINE 媒體代理 |
| [data](./data.md) | D1 手動備份與下載（admin-only） |

---

## 與其他文檔的關係

```
modules/      ← 你在這裡（使用者手冊）
architecture/ ← 系統設計、效能優化、資料庫
reference/api/ ← 機讀 API 規格
guides/       ← 部署、KV 最佳實踐、設定指南
claude/       ← Claude Code 開發指引
```

- 想知道**某模組怎麼用** → modules/
- 想知道**API 規格細節** → reference/api/
- 想**部署 / 維運** → guides/

---

## Durable Objects 速查表

| DO | 主要服務模組 |
|----|--------------|
| `ConversationRoom` | websocket |
| `UserConnection` | websocket |
| `MessageBroadcaster` | websocket（事件廣播，其他模組經 `WebSocketBroadcastService` 使用）、system（健康檢查） |
| `DelayedMessageBuffer` *(alias for `DelayedMessageScheduler`，綁定 `DELAYED_MESSAGE_SCHEDULER`)* | conversations（撤回窗口） |
| `LockCoordinator` *(在 services/ 不在 durable-objects/)* | 分散式鎖（`src/services/distributed-lock-service.ts`） |
| `LatestMessageCacheCoordinator` | 已不再被寫入；僅 websocket `GET /api/websocket/metrics` 回報綁定存在 |
| `CustomerConversationDO` | customer-conversations, conversations, queue |
| `CustomerMessageDO` | customer-conversations |
| `RateLimiterDO` | 限流 middleware（`src/middleware/rate-limiter.ts`）、liff |

> 完整 DO 對應、alarm 停止條件與 WebSocket 路徑見 [`../architecture/DURABLE_OBJECTS.md`](../architecture/DURABLE_OBJECTS.md)。
