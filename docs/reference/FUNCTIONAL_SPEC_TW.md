# 多渠道整合系統功能規格

**文件狀態**：Canonical truth source  
本文是本系統的完整功能規格，與英文版 [`FUNCTIONAL_SPEC.md`](./FUNCTIONAL_SPEC.md) 內容一致（英文版另列各功能的 API 端點）。若 README、使用指南、API 參考或模組文件與本文不一致，應以本文為優先依據，直到本文被更新為止。完整 HTTP 端點清單見 [`api/ROUTE_TABLE.md`](./api/ROUTE_TABLE.md)。

## 2. 產品摘要

多渠道整合系統是一套客服對話與團隊協作平台，整合 LINE OA、Facebook Messenger 與 Shopee 聊天，提供統一收件匣、LINE/LIFF 整合、團隊指派、團隊管理、標籤、客戶資料、群發訊息、自動回覆、檔案、通知、儀表板與報表、稽核、監控、資料匯出與備份、系統管理能力。

角色採雙層模型：系統角色 `admin` / `agent`；團隊角色 `member` / `lead` / `supervisor`（每個團隊各自設定）。對話只能指派給團隊，不指派給個人。

## 3. 功能涵蓋地圖

| 層級 | 模組 | 主要功能 |
| --- | --- | --- |
| 身份與存取 | 認證 | 登入、登出、JWT（HttpOnly cookie）、密碼政策、權限 |
| 組織與工作分配 | 團隊、指派、轉移 | 團隊管理、成員帳號管理、對話指派、轉移 |
| 對話與訊息 | 對話、訊息、撤回窗口、客戶對話 | 收件匣、訊息收發、批次操作、撤回、客戶對話訊息 |
| 客戶資料 | 客戶、標籤、資料管理 | 客戶資料、標籤、客戶標籤關聯、資料匯出與備份 |
| 自動化與觸達 | 自動回覆、群發訊息、通知 | 規則、觸發條件、營業時間、日誌、群發、通知 |
| 渠道 | 渠道整合、LIFF、檔案 | LINE / Facebook / Shopee Webhook、Shopee 授權、LIFF、檔案上傳與下載 |
| 分析與治理 | 儀表板、報表、活動稽核、監控 | 儀表板、報表、稽核記錄與還原、健康檢查 |
| 平台基礎 | WebSocket、佇列、系統 | 即時連線、LINE 事件佇列、系統設定 |

## 4. 使用者介面導覽

| 使用者工作 | 前端路由 | 主要頁面 |
| --- | --- | --- |
| 總覽與營運狀態 | `/dashboard` | `Dashboard.vue` |
| 對話處理與收件匣 | `/conversations`、`/conversations/:id` | `ConversationsTable.vue`、`ConversationDetail.vue` |
| 客戶標籤管理 | `/tags` | `CustomerTags.vue` |
| 群發訊息 | `/broadcasts` | `BroadcastView.vue` |
| 通知 | `/notifications` | `NotificationList.vue` |
| 個人資料與改密碼 | `/profile` | `ProfileView.vue` |
| 資料匯出與備份 | `/data/export`、`/data/backup`（admin） | `DataManagement.vue` |
| 報表 | `/reports/*` | `Reports.vue` |
| 團隊與成員管理（admin） | `/team` | `TeamManagement.vue` |
| 渠道管理（admin） | `/channels` | `ChannelManagement.vue` |
| 自動回覆管理（admin） | `/auto-reply` | `AutoReply.vue` |
| 活動記錄（admin） | `/activities` | `ActivityLog.vue` |
| 系統設定（admin） | `/settings/general`、`/settings/advanced`、`/settings/maintenance/health` | `SystemSettings.vue` |
| API 監控（admin） | `/monitoring/api` | `ApiMonitor.vue` |
| 即時連線監控（admin） | `/monitoring/websocket` | `WebSocketMonitoring.vue` |

admin 專用頁面在 `frontend/src/router/index.ts` 以 `meta.requiresAdmin` 標示。

## 5. 核心功能規格

### 5.1 認證

**目的**  
處理登入、登出、token 刷新、個人資料與密碼。

**功能**

- Email / 密碼登入，登入有依來源與依帳號的限流。
- access token（2 小時）與 refresh token（7 天）以 HttpOnly cookie 發放；寫入請求需帶 `X-CSRF-Token` 標頭。
- refresh token 輪替並偵測重複使用；refresh 時重新讀取團隊歸屬。
- 密碼政策：`changeable`、`unchangeable`、`must_change`；強制改密碼時發放一次性 token。
- 查詢與修改自己的顯示名稱、修改自己的密碼。
- 舊版 SHA-256 密碼雜湊在登入成功時自動升級為 bcrypt。

### 5.2 渠道整合

**目的**  
整合外部通訊渠道，接收 webhook 事件並管理渠道設定。

**功能**

- 接收 LINE、Facebook Messenger、Shopee 的 webhook，並驗證簽章。
- 將外部訊息轉換為內部對話與訊息。
- 回覆或推播外部渠道訊息。
- 管理渠道設定（admin）：建立、更新、停用、驗證、統計、健康狀態；憑證加密儲存。
- Shopee 店鋪以 OAuth 授權。

### 5.3 系統

**目的**  
提供系統設定、統計與整合狀態。

**功能**

- 系統設定讀取（所有登入者）與更新（admin），包含撤回窗口秒數。
- 查詢伺服器實際使用的整合憑證狀態（不回傳密鑰，admin）。
- 系統統計：訊息、客戶、對話、線上客服數。
- 設定頁：一般設定、進階設定、系統健康檢查。

### 5.4 客戶

**目的**  
管理客戶資料、對話關聯與客戶標籤。

**功能**

- 以 `(platform, platformUserId)` 識別跨平台客戶。
- 查詢客戶清單與單一客戶（含其對話）；非 admin 只看到來源團隊屬於自己團隊、或沒有來源團隊的客戶。
- 設定客服自訂的客戶名稱（`customName`）。
- 查詢與整批取代客戶標籤。

### 5.5 團隊管理

**目的**  
管理客服團隊、成員帳號、團隊與客服的關聯，用於組織分工與對話分派。

**功能**

- 團隊清單（含成員數）、建立、更新、軟刪除。
- 一位客服可屬於多個團隊，每個團隊有各自的角色，並可設定主團隊。
- 取得團隊成員；批次加入、批次移出成員。
- 客服帳號管理（admin）：建立、編輯、啟用/停用、變更系統角色、刪除、重設密碼、email 重複檢查。
- 批次刪除、批次更新、批次編輯與復原。
- 團隊 LIFF QR Code 產生與掃描統計。
- 沒有 email 邀請流程；客服帳號由 admin 建立。

### 5.6 LIFF

**目的**  
支援客戶掃描團隊 QR Code 後的 LINE LIFF 綁定流程。

**功能**

- 提供 LIFF 前端初始化設定（LIFF ID、Bot ID）。
- 查詢 LIFF 頁顯示的團隊資訊。
- 以 LINE ID token 驗證身分後，將客戶指派到團隊；客戶掃描新團隊 QR 時重新指派並廣播。
- 記錄 QR 掃描次數。
- 對已是好友的使用者送出歡迎訊息。

### 5.7 客戶對話

**目的**  
客服端讀取與送出客戶對話訊息的路徑，由 Durable Object 處理。

**功能**

- 經 `CustomerMessageDO` 讀取與送出客戶對話訊息。
- 查詢目前回覆是否仍可使用免費 LINE Reply API 及到期時間。
- 客戶對話 WebSocket。
- 需 JWT 並檢查對話可見範圍。

### 5.8 對話

**目的**  
提供統一對話收件匣、對話生命週期管理、團隊指派與轉移。

**功能**

- 取得對話清單與單一對話；非 admin 只看到指派給自己團隊的對話與未指派的共用池。
- 對話統計與等待回覆清單。
- 指派給團隊、解除指派、跨團隊轉移（寫入 `conversation_transfers`）。
- 結案與重新開啟；已結案對話在客戶再次來訊時自動重開。
- 批次操作：指派、結案、重新開啟、設定優先度、加標籤、移除標籤。
- 本人標記已讀 / 未讀。
- 對話不可刪除。

**指派與轉移規則**

- 指派會把對話分配給指定團隊。
- 轉移會將既有對話從目前團隊轉給另一個團隊。

### 5.9 訊息

**目的**  
提供對話訊息的讀取、傳送、搜尋、撤回與匯出。

**功能**

- 依對話取得訊息（分頁）與傳送訊息。
- 對話內訊息搜尋。
- 編輯與撤回訊息（寄件者或 admin）。
- 送出前上傳附件到 R2。
- 匯出訊息：後端支援 JSON、CSV、TXT；前端另可產生 PDF。
- 沒有通用的 `/api/messages` CRUD、轉寄、訊息標籤或批次建立功能。

### 5.10 佇列

**目的**  
非同步處理 LINE webhook 事件。

**功能**

- Cloudflare Queue `line-message-queue` 把 LINE webhook 事件交給佇列 consumer 處理，webhook 可先快速回應。
- 處理失敗的訊息進入 dead-letter queue `line-message-dlq`。
- 沒有佇列 HTTP API。

### 5.11 WebSocket 與即時事件

**目的**  
提供對話、訊息、指派、通知等狀態改變的即時通訊。

**功能**

- 以 access cookie 驗證並檢查 Origin 後建立 WebSocket 連線；帶 `conversationId` 時進入該對話的 `ConversationRoom`，否則連到使用者的 `UserConnection`。
- 每位使用者與全域連線上限；可由遷移設定開關 WebSocket。
- 後端在資料異動後廣播事件（新訊息、對話更新、指派與轉移、標籤變更、通知）。
- 團隊成員上線狀態。
- 健康、readiness、liveness 探針；admin 可查看連線指標、指標歷史與各 Durable Object 健康狀態。

### 5.12 資料管理

**目的**  
提供對話紀錄匯出與資料庫備份。

**功能**

- `/data/export`：匯出對話紀錄，可選 JSON、CSV、TXT、PDF，並設定日期區間與筆數；資料來自訊息匯出 API。
- `/data/backup`（admin）：列出 R2 備份、立即執行完整 D1 備份、下載備份檔。

### 5.13 標籤

**目的**  
提供客戶分類標記，支援顏色、描述與使用統計；對話經由客戶取得標籤。

**功能**

- 建立、更新、軟刪除標籤；新標籤一律為全局標籤。
- 標籤列表與搜尋。
- 取得標籤使用統計。
- 依標籤取得相關客戶與對話（依團隊範圍過濾）。
- 建立、更新、刪除會寫入可還原的活動紀錄。
- 前端提供標籤列表、建立、編輯、刪除與顏色管理。

### 5.14 自動回覆

**目的**  
根據關鍵字、規則、營業時間或其他條件自動回覆 LINE 客戶訊息。

**功能**

- 建立、讀取、更新、刪除自動回覆規則（寫入限 admin）。
- 觸發類型：`welcome`、`keyword`、`off_hours`、`fallback`；條件類型：`exact`、`contains`、`regex`、`message_type`。
- 設定回覆動作（文字、圖片、Flex Message）、優先順序與啟用狀態。
- 團隊規則與全域規則。
- 管理團隊營業時間。
- 查詢自動回覆日誌與每日統計。
- 前端提供規則、營業時間與日誌視圖。

### 5.15 檔案管理

**目的**  
管理訊息附件與上傳檔案，存放於 R2。

**功能**

- 上傳檔案。
- 以 HMAC 簽章的網址下載檔案。
- 代理 LINE 訊息內容（已存於 R2 時直接取用）。
- 刪除檔案。
- 維護檔案 metadata、大小、類型與存放資訊。

### 5.16 通知

**目的**  
向使用者通知新訊息、指派、轉移、系統狀態或其他事件。

**功能**

- 取得自己的通知清單、最近通知、未讀數與統計。
- 標記單一通知已讀、全部標記已讀。
- 刪除通知。
- 讀取與更新通知設定。
- 經 WebSocket 即時送達。

### 5.17 撤回窗口（延遲送出）

**目的**  
讓客服送出的訊息先保留一段時間，期間內可撤回。

**功能**

- 由系統設定 `advanced.recallWindowSeconds` 控制（0、5、10、15、30、60、120、300 秒；0 為關閉，預設值）。
- 窗口期間訊息暫存在 `DelayedMessageBuffer` Durable Object，到期後送出；期間內撤回即取消送出。
- 沒有獨立的延遲訊息 API 或面板。

### 5.18 報表

**目的**  
產生並保存報表檔。

**功能**

- 產生報表、報表庫、報表詳情、下載、刪除、批次操作、報表統計。
- 前端提供報表儀表板、範本、產生器與檢視頁。
- `agent` 角色沒有報表權限，實際上只有 admin 能使用報表 API。

### 5.19 活動稽核

**目的**  
記錄系統操作，供稽核與還原。

**功能**

- 活動紀錄清單與篩選；admin 看全部，其他人只看自己的紀錄。
- 活動統計概覽（admin）。
- 還原可逆的操作（admin）。
- 已知缺口：前端 `ActivityLog.vue` 呼叫 `/api/activities/export`，但後端沒有此路由。

### 5.20 監控

**目的**  
監控系統健康、API 與即時連線狀態。

**功能**

- 公開健康檢查（含 D1 檢查）與登入後的完整系統健康檢查。
- 回報行程內 circuit breaker 狀態。
- API 監控頁（admin）：基礎設施探測、頻道檢查、各端點指標。
- 即時連線監控頁（admin）。
- 檢查關鍵環境變數是否已設定（admin）。
