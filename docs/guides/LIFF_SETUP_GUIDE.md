# LIFF 設置指南 - QR Code 團隊精確綁定

## 概述

本指南說明如何設置 LINE LIFF (LINE Front-end Framework) 以實現 QR Code 掃描後的精確團隊綁定。

### 為什麼需要 LIFF？

LINE 的標準 QR Code 加好友連結 (`https://line.me/R/ti/p/{botId}?ref={token}`) 中的 `ref` 參數**不會**被傳遞到 follow 事件中。這是 LINE 平台的限制，導致無法精確識別用戶是從哪個團隊的 QR Code 加入的。

LIFF 方案通過中間頁面解決這個問題：

```
用戶掃描 QR Code → 打開 LIFF 頁面（帶 team 參數）→ LIFF 取得 ID token → 後端驗證後精確綁定到團隊
```

## 設置步驟

### 1. 創建 LIFF 應用

1. 登入 [LINE Developers Console](https://developers.line.biz/console/)
2. 選擇你的 LINE Official Account 對應的 Provider
3. 選擇或創建一個 LINE Login Channel
4. 在左側選單點擊「LIFF」
5. 點擊「Add」創建新的 LIFF 應用

### 2. 配置 LIFF 應用

填寫以下資訊：

| 欄位 | 值 | 說明 |
|------|-----|------|
| LIFF app name | Multi-Channel QR Bind | 應用名稱 |
| Size | Full | 全螢幕顯示 |
| Endpoint URL | `https://your-frontend-domain.com/liff/team-join.html` | 前端 LIFF 頁面 URL |
| Scope | `profile`、`openid`（兩者都要勾選） | `profile` 取得用戶名稱與頭像；`openid` 讓 `liff.getIDToken()` 回傳 ID token |
| Bot link feature | Aggressive | 自動提示加好友 |

> **`openid` 是必要的。** `frontend/public/liff/team-join.html` 會把 `liff.getIDToken()` 取得的 ID token 送給 `POST /api/liff/assign-team` 和 `POST /api/liff/welcome`，後端向 LINE 驗證後才採用其中的用戶 ID，不再信任前端傳來的 `lineUserId`。沒有勾選 `openid` 時 `getIDToken()` 會回傳 `null`，這兩個端點會回 401，QR Code 加入團隊的流程會失敗。
>
> 已建立的 LIFF 應用：到 LINE Developers Console → LINE Login channel → **LIFF** 分頁 → 點進該應用 → **Scopes**，確認 `openid` 已勾選後儲存。

### 3. 獲取 LIFF ID

創建完成後，你會獲得一個 LIFF ID，格式類似：`1234567890-abcdefgh`

### 4. 配置環境變數

後端在 `wrangler.toml` 的 `[vars]`（LIFF 前端頁面透過 `GET /api/liff/config` 取得 LIFF ID，前端不需要另外設定）：

```toml
[vars]
# LINE OA Basic ID（QR Code 與 /api/liff/config 使用）
LINE_BOT_ID = "@your-bot-id"
# 步驟 3 取得的 LIFF ID
LINE_LIFF_ID = "1234567890-abcdefgh"
# 前端網址
FRONTEND_URL = "https://your-frontend-domain.com"
# 後端網址（回傳給 LIFF 頁面作為 apiEndpoint）
BACKEND_URL = "https://your-backend-domain.com"
```

### 5. 部署

1. 部署後端：`bun run deploy`
2. 部署前端：`bun run deploy:pages`

## 流程說明

### QR Code 生成

管理員在團隊頁面產生 QR Code（`POST /api/teams/:id/qr-code/liff`，admin）時，系統產生指向 LIFF 的網址並存入 `team_liff_qr_codes`：

```
https://liff.line.me/{LINE_LIFF_ID}?team={teamId}
```

### 用戶掃描流程

1. 用戶掃描 QR Code，在 LINE 內開啟 LIFF 頁面 `liff/team-join.html`
2. 頁面呼叫 `GET /api/liff/config` 取得 LIFF ID，呼叫 `GET /api/liff/teams/:teamId` 顯示團隊資訊
3. 用戶未登入時自動跳轉 LINE 登入，取得 LINE Profile
4. 頁面送出 `POST /api/liff/assign-team`（帶 `idToken`），後端驗證 ID token 後寫入 `customer_team_assignments`
5. 若用戶已是好友，頁面再呼叫 `POST /api/liff/welcome` 送出歡迎訊息；否則引導加好友，之後由 follow 事件依 `customer_team_assignments` 指派團隊

### API 端點

| 端點 | 方法 | 認證 | 說明 |
|------|------|------|------|
| `/api/liff/config` | GET | 公開 | LIFF 前端初始化設定（LIFF ID、Bot ID） |
| `/api/liff/teams/:teamId` | GET | 公開 | LIFF 頁顯示的團隊資訊 |
| `/api/liff/assign-team` | POST | 公開（LINE ID token 驗證） | 記錄團隊指派 |
| `/api/liff/welcome` | POST | 公開（LINE ID token 驗證） | 對已是好友的使用者送歡迎訊息 |

`assign-team` 與 `welcome` 對被拒絕的請求有 IP 封鎖（429）。

## 故障排除

### LIFF 初始化失敗

- 確認 `LINE_LIFF_ID` 正確（`GET /api/liff/config` 未配置時回 500）
- 確認 Endpoint URL 與實際部署 URL 一致
- 確認在 LINE 應用內開啟（非外部瀏覽器）

### assign-team / welcome 回 401

- 確認 LIFF 應用已勾選 `openid` scope

### 綁定失敗

- 檢查後端日誌（`bunx wrangler tail`）
- 確認 CORS 設置允許前端域名（`src/config/cors.ts`）
