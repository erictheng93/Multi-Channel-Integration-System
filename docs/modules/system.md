# System 模組 — 健康檢查、系統統計與設定

> **位置**: `src/modules/system/`  
> **角色**: 系統層端點的來源 — 健康度、KPI 統計、系統設定、API 監控。

---

## 1. 這個模組是什麼？

System 模組提供「系統層」的端點：健康檢查、KPI 統計（今日訊息、線上客服、平均回應時間、滿意度）、系統設定讀寫、整合憑證狀態與 API 監控，以及一個 admin 資料修補端點。

## 2. 解決什麼問題？

| 場景 | System 模組做什麼 |
|---|---|
| 部署後確認系統還活著 | `GET /api/system/health`（含 D1 `SELECT 1`；`health:check` 腳本與 CI 使用） |
| 早會看「今天表現」 | `GET /api/system/stats` 給 KPI 卡片 |
| 管理員調整撤回窗口等系統設定 | `PUT /api/system/settings` |
| 檢查 LINE / FB 等外部 API 是否正常 | `GET /api/system/api-status`（KV 快取 60 秒） |

## 3. 主要功能

- **健康檢查**：`/api/system/health`（公開）、`/api/health/health`（公開，基本）、`/api/health/system`（JWT，完整：DB / KV / R2 / DO / Queue）
- **系統統計**：今日訊息、線上客服（最近 5 分鐘有活動）、平均回應時間（最近 24 小時）、滿意率
- **系統設定**：`system_settings` 表的讀寫（handler 在 `handlers/system-legacy.ts`，路由在 `src/handlers/system-settings-router.ts`）
- **環境設定檢查**：`/api/system/config-check` 檢查關鍵環境變數
- **資料修補**：`POST /api/admin/migrations/backfill-legacy-filenames`（預設 dry-run）

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `Dashboard.vue` | 消費 `/api/system/stats` |
| `SystemSettings.vue` | 設定殼層（巢狀路由），讀寫 `/api/system/settings` |
| `ApiMonitor.vue` | 消費 `/api/system/api-status` |

## 5. 主要 API 端點

| 方法 | 路徑 | 驗證 | 用途 |
|---|---|---|---|
| GET | `/api/system/health` | 公開 | 健康檢查（含 D1） |
| GET | `/api/health/health` | 公開 | 基本健康檢查 |
| GET | `/api/health/system` | JWT | 完整系統健康檢查 |
| GET | `/api/system/stats` | JWT | 儀表板 KPI |
| GET | `/api/system/settings` | JWT | 讀取系統設定 |
| PUT | `/api/system/settings` | admin | 更新系統設定 |
| GET | `/api/system/integrations/runtime-status` | admin | 伺服器實際使用的整合憑證狀態（不回傳密鑰） |
| GET | `/api/system/api-status` | admin | API 監控 |
| GET | `/api/system/config-check` | admin | 環境變數檢查（註冊於 `src/routes/pre-registry-routes.ts`） |
| POST | `/api/admin/migrations/backfill-legacy-filenames` | admin | 補齊舊附件檔名的副檔名 |

## 6. 涉及的 Durable Objects

`/api/health/system` 會檢查 `MessageBroadcaster` 等綁定；其餘端點**不直接互動**。

## 7. 邊界案例與小細節

- **時區處理用 UTC**：`today.setUTCHours(0,0,0,0)` 避免日光節約問題
- **滿意率算法**：`rating >= 4` 才算 satisfied；無評價預設 0

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| Dashboard KPI 卡空 | 確認 `/api/system/stats` 200；檢查 D1 連線 |
| 健康檢查時好時壞 | 看是否觸發限流；查 Cloudflare 狀態頁 |

---

**相關模組**：[monitoring](./monitoring.md)（公開存活檢查）、[data](./data.md)（備份）
