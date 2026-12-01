# Monitoring 模組 — 公開存活檢查

> **位置**: `src/modules/monitoring/`  
> **角色**: 一個不觸發 Durable Object 的公開存活檢查端點。

---

## 1. 這個模組是什麼？

Monitoring 模組目前只剩 `handlers/monitoring-main.ts` 的一個端點：`GET /api/monitoring/health`。它只回報 Worker 行程內的 WebSocket 斷路器狀態（`src/services/websocket-circuit-breaker.ts`），刻意不探測任何 DO——這個端點沒有認證，任何人都能反覆呼叫，若觸發 DO 請求就等於把外部流量轉成 DO 帳單。

## 2. 解決什麼問題？

| 場景 | Monitoring 模組做什麼 |
|---|---|
| 外部監控要知道 Worker 是否存活 | `GET /api/monitoring/health` |
| 斷路器已跳開 | 回 `degraded` + HTTP 207 |

細部指標在其他模組：WebSocket / DO 指標見 [websocket](./websocket.md)（`/api/websocket/metrics` 等，admin），系統健康見 [system](./system.md)。

## 3. 主要功能

- **存活檢查**：`healthy` / `degraded` 兩態，依斷路器是否為 `OPEN`

## 4. 操作介面入口

無前端頁面直接使用此端點。

## 5. 主要 API 端點

| 方法 | 路徑 | 驗證 | 用途 |
|---|---|---|---|
| GET | `/api/monitoring/health` | 公開 | 存活檢查（斷路器狀態） |

## 6. 涉及的 Durable Objects

**不使用 DO**（刻意設計，見第 1 節）。

## 7. 邊界案例與小細節

- **HTTP 207 Multi-Status**：斷路器 `OPEN` 時回 207 與 `status: 'degraded'`，否則 200
- **斷路器狀態是單一 isolate 的行程內狀態**：不代表所有 Worker isolate

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 回 207 degraded | WebSocket 斷路器跳開；查 `wrangler tail` 找觸發原因 |

---

**相關模組**：[system](./system.md)、[websocket](./websocket.md)
