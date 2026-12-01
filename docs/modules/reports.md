# Reports 模組 — 報表生成

> **位置**: `src/modules/reports/`  
> **角色**: 報表的產生、儲存與下載（admin 專用）。

---

## 1. 這個模組是什麼？

Reports 模組產生「成品報告」—— 依類型與格式產出、存到 R2（`R2_BUCKET`），供瀏覽、下載、刪除。

## 2. 解決什麼問題？

| 場景 | Reports 模組做什麼 |
|---|---|
| 合規要求 SLA 報表 | `POST /api/reports` 產生 `sla_compliance` 類型 |
| 想看歷史報表 | `GET /api/reports` 列表 |
| 要把報表給別人 | `GET /api/reports/:id/download` |

## 3. 主要功能

- **24 種宣告的報表類型**：定義於 `types/report-config.ts` 的 `REPORT_TYPE_CONFIG`；但 `services/report-generator-service.ts` 只實作 `conversation_summary`、`agent_performance`、`message_statistics` 三種，其餘回 `Unsupported report type`
- **格式**：只有 JSON 與 CSV 真的序列化；`supportedFormats` 列出的 Excel / PDF / HTML 會輸出 JSON
- **報表庫**：瀏覽、下載、刪除
- **批次操作**：`POST /api/reports/batch`
- **統計**：`GET /api/reports/stats`
- **排程執行**：cron 觸發 `ReportSchedulerService.processScheduledReports()`，處理 `scheduled_reports` 表中到期的排程；目前沒有建立 / 管理排程的 HTTP 端點

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `Reports.vue` | 主入口（router-view shell） |
| `ReportParameterForm` / `ReportTypeSelector` / `ReportViewerMetadata` | 設定 / 檢視 |
| `SidebarWidgets.vue` | 側邊報表清單與快捷 |

## 5. 主要 API 端點

權限判定實際上只放行 admin。

| 方法 | 路徑 | 驗證 | 用途 |
|---|---|---|---|
| GET | `/api/reports` | JWT + `report.read` | 列表 |
| POST | `/api/reports` | JWT + 產生權限（特殊類型限 admin） | 產生報表 |
| GET | `/api/reports/stats` | admin | 統計 |
| POST | `/api/reports/batch` | admin | 批次操作 |
| GET | `/api/reports/:id` | JWT + `report.read` | 詳細 |
| GET | `/api/reports/:id/download` | JWT + 下載權限 | 下載 |
| DELETE | `/api/reports/:id` | JWT + `report.delete` | 刪除 |

## 6. 涉及的 Durable Objects

**不直接使用 DO**。報表 metadata 存 D1，檔案存 R2。

## 7. 邊界案例與小細節

- **REPORT_TYPE_CONFIG dispatch**：每個類型都映射到 metadata（名稱、支援格式、預估時間、權限），`middleware/reports-validation.ts` 以它驗證 `type` 與 `format`
- **R2 物件遺失**：下載時找不到 R2 物件會記錄錯誤

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 報表生成超慢 | 看 `estimatedGenerationTime`；是否查詢時間範圍太大 |

---

**相關模組**：[system](./system.md)、[activities](./activities.md)
