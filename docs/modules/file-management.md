# File-Management 模組 — 檔案上傳與儲存

> **位置**: `src/modules/file-management/`  
> **角色**: 檔案上傳、簽章下載與 LINE 媒體代理（背後是 R2）。

---

## 1. 這個模組是什麼？

檔案進出系統走這裡：上傳、驗證（大小 / MIME / 副檔名）、存到 Cloudflare R2（`R2_BUCKET`）、以 HMAC 簽章網址提供下載，以及代理 LINE 媒體內容。

## 2. 解決什麼問題？

| 場景 | File-Management 模組做什麼 |
|---|---|
| 上傳一般檔案（`FileUploader.vue`） | `POST /api/files/upload` → 驗證 → R2（對話內附件走 conversations 模組的 `POST /api/conversations/:id/attachments`） |
| 前端或 LINE 要下載附件 | `GET /api/files/public/*` 或 `/api/files/download/:attachmentId`，需有效簽章 |
| 客戶從 LINE 傳來的圖片要顯示在後台 | `GET /api/files/line-proxy/:lineMessageId` 以憑證向 LINE 取內容並回存 R2 |
| 刪除誤傳檔案 | `DELETE /api/files/:fileId`（上傳者、admin，或能看到該對話者） |

## 3. 主要功能

- **多格式上傳**：圖片 / 影音 / 音訊 / 文件 / 壓縮檔，依類型套不同上限（`constants/file-config.ts`）
- **R2 儲存**：寫入失敗自動重試（3 次，1 秒間距，`services/storage-service.ts`）
- **簽章下載**：公開下載路徑以 `sig` / `exp` HMAC 簽章保護，簽章綁定 R2 key
- **LINE 內容代理**：向 LINE API 取媒體並回存 R2（自我修復）

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `components/file/FileUploader.vue`、`composables/file-upload/uploadTransport.ts` | 上傳 / 刪除 |
| `composables/message/useMessageAttachment.ts` | 對話附件下載與 LINE 內容代理 |
| `frontend/src/api/files.ts` | API client |

## 5. 主要 API 端點

| 方法 | 路徑 | 驗證 | 用途 |
|---|---|---|---|
| POST | `/api/files/upload` | JWT | 上傳（multipart / form-data） |
| DELETE | `/api/files/:fileId` | JWT（handler `canDeleteFile`） | 刪除 |
| GET | `/api/files/public/*` | 公開（需有效 HMAC 簽章 `sig`/`exp`） | 以 R2 key 下載 |
| GET | `/api/files/download/:attachmentId` | 公開（需有效 HMAC 簽章） | 以附件 ID 下載 |
| GET | `/api/files/line-proxy/:lineMessageId` | JWT | 代理 LINE 媒體內容 |

另有 3 條 `OPTIONS` 路由註冊在 `handlers/file-proxy.ts`，但全域 CORS 中介層先回應所有 `OPTIONS`，它們實際不會執行。

## 6. 涉及的 Durable Objects

**不直接使用 DO**。

## 7. 邊界案例與小細節

- **大小依類型不同**：圖片 5MB / 影片 20MB / 音訊 10MB / 文件 10MB / 其他 10MB
- **驗證鏈**：min 1 byte → max size → MIME 白名單 → 副檔名映射
- **沒有真正的縮圖**：`generateThumbnail()` 對圖片直接回傳原檔網址
- **無效簽章回 404**：不透露檔案是否存在

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 上傳被拒 | 看是否超出該類型上限或 MIME 不符 |
| 下載回 404 | 簽章缺失、過期或與 R2 key 不符 |
| LINE 圖片顯示不出來 | 確認 line-proxy 能取得該頻道的 LINE 憑證 |

---

**相關模組**：[conversations](./conversations.md)、[customer-conversations](./customer-conversations.md)
