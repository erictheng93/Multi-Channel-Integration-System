# R2 自定義域名配置指南

## 概述

本專案使用 Cloudflare R2 儲存檔案附件,並可透過自定義域名對外提供檔案網址。專案只有一個生產環境,沒有 staging / develop 專用的 bucket。

## 綁定與環境變數

`wrangler.toml`:

```toml
[vars]
# R2 Storage Public URL - For file access
STORAGE_PUBLIC_URL = "https://your-storage-domain.example.com"

[[r2_buckets]]
binding = "R2_BUCKET"
bucket_name = "mcis-files"

[[r2_buckets]]
binding = "R2_BACKUP"
bucket_name = "mcis-backups"
```

- `R2_BUCKET`(`mcis-files`)存放附件與 QR Code 圖檔;`R2_BACKUP`(`mcis-backups`)存放 D1 備份。
- `getStoragePublicUrl()`(`src/config/runtime.ts`)在生產環境讀取 `STORAGE_PUBLIC_URL`(相容舊名 `R2_PUBLIC_URL`);兩者皆未設定會直接拋錯。非生產環境預設為 `http://localhost:8787/files`。

## 設定自定義域名

1. Cloudflare Dashboard → R2 → `mcis-files` → Settings → Custom Domains → 加入域名。
2. 把 `wrangler.toml` 的 `STORAGE_PUBLIC_URL` 改成該域名(不含結尾斜線)。
3. `bun run deploy`。

## 故障排除

### 檔案無法存取
1. 檢查 R2 bucket 的 CORS 設定(Dashboard → R2 → `mcis-files` → Settings → CORS Policy)
2. 確認自定義域名 DNS 設定正確
3. 驗證 `STORAGE_PUBLIC_URL` 設定

### 上傳失敗
1. 檔案大小上限為 10MB(`FILE_UPLOAD_ABSOLUTE_MAX`,`src/constants/limits.ts`)
2. 確認檔案類型在允許清單中
3. 檢查 R2 bucket 權限設定

## 相關檔案

- `wrangler.toml`:Worker 配置和 R2 綁定
- `src/config/runtime.ts`:`getStoragePublicUrl()`
- `src/modules/file-management/`:檔案上傳與代理下載
