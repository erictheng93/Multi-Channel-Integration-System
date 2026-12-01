# 客戶資料收集完整指南

##  概述

這個 LINE Bot 系統已經完整實現了客戶資料收集功能。當客戶傳送訊息時，系統會自動收集並儲存客戶的詳細資訊到 Cloudflare D1 資料庫中。

##  自動收集的客戶資訊

### 基本資訊
- **LINE 用戶ID** (`platform_user_id`): 唯一識別碼
- **顯示名稱** (`display_name`): 用戶的 LINE 顯示名稱
- **頭像URL** (`avatar_url`): 用戶的 LINE 頭像圖片
- **平台** (`platform`): `line` 或 `facebook`

### 時間戳記
- **建立時間** (`created_at`): 首次接觸時間
- **更新時間** (`updated_at`): 最後更新時間

##  資料收集流程

```
1. 客戶發送訊息到 LINE
   ↓
2. LINE 平台發送 Webhook 到 Worker
   ↓
3. Worker 調用 LINE Profile API 獲取用戶詳細資訊
   ↓
4. 檢查客戶是否已存在於資料庫
   ↓
5. 如果是新客戶：建立新記錄
   如果是現有客戶：更新資訊（如有變更）
   ↓
6. 儲存或更新客戶資料到 D1 資料庫
   ↓
7. 繼續處理訊息和對話邏輯
```

## 資料庫結構

`customers` 表的欄位以 `docs/architecture/SCHEMA.md` 為準(由正式環境產生)。`(platform, platform_user_id)` 唯一;另有 `custom_name`(客服自訂暱稱)、`source_team_id`、`deleted_at`(軟刪除)。

##  API 端點

皆需 JWT(結果依團隊範圍過濾),完整清單見 `docs/reference/api/ROUTE_TABLE.md`:

- `GET /api/customers` - 客戶列表
- `GET /api/customers/:customerId` - 客戶詳情與其對話
- `PATCH /api/customers/:customerId` - 設定客服自訂暱稱 `customName`
- `GET /api/customers/:customerId/tags`、`PUT /api/customers/:customerId/tags` - 客戶標籤

##  隱私和安全

### 資料保護
- 所有客戶資料儲存在 Cloudflare D1
- 使用 HTTPS 加密傳輸
- LINE Webhook 簽名驗證

### 資料最小化
- 只收集必要的客戶資訊
- 遵循 LINE 平台的隱私政策
- 支援資料更新和軟刪除(`deleted_at`)
