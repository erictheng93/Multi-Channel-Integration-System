# 企業級多渠道客服整合系統 — 專案總覽

> 本文件取代你過去拿到的 8 段式「核心功能模組」描述，覆蓋現行 v4.0.0 的真實能力範圍。  
> **最後更新**: 2026-12-01 · 對應版本 **v4.0.0 (Enterprise-Ready WebSocket System)**
> **狀態標記口徑**（本文件單一事實來源，README 不再重複列出）：✅ 已實作且為實際上線路徑 · ⚠️ 部分完成/有落差 · ❌ 宣稱存在但未實作或路徑未接通
> 逐項核對日期 **2026-07-29**；**2026-12-01** 依當日刪除的 HTTP 端點與模組（agents、sessions、analytics、realtime、delayed-message HTTP API、大部分 `/api/messages` 等）重新核對受影響的項目。現存端點以 `docs/reference/api/ROUTE_TABLE.md` 為準。

---

## 主要功能

統一管理來自 **LINE OA、Facebook Messenger、Shopee 聊聊** 的客戶訊息，讓客服人員可以在單一介面處理所有平台的對話（Facebook 目前僅收訊，送訊路徑未接通，見 §1）。底層採 **Cloudflare Workers (Hono) + Vue 3 + TypeScript strict** + **Durable Objects + D1 + KV + R2 + Queues** 全雲端架構；「1000+ 併發連線、P95 < 500ms」為設計目標，**非已驗證數據**，目前僅有的壓測紀錄是 100 併發、P95 1795ms（見 §8）。

---

## 14 大功能模組

### 1. 多渠道整合
- ✅ **LINE OA 完整整合** — Webhook 處理、訊息收發、客戶資料自動收集
- ⚠️ **Facebook Messenger** — 收訊（Webhook 接收、客戶建立、對話處理）已完成，與 LINE 同等級。**送訊路徑未接通**：實際送訊服務 `src/modules/conversations/services/message-delivery-service.ts` 只有 LINE 與 Shopee 分支，沒有 Facebook，客服目前**無法回覆 Facebook 客戶**（`src/durable-objects/delayed-message/retry-handler.ts` 有雙平台發送程式碼，但目前送出流程沒有呼叫到它）。這是待修復的功能缺口。
- ✅ **Shopee 聊聊** — OAuth 授權（`/api/integrations/shopee/*`）、Push webhook（`POST /api/webhook/shopee`，經 Queue 處理）、回覆送出（`shopee-chat-sender.ts`）、每晚 token 續期
- ✅ **AES-256-GCM 憑證加密** — 渠道 token 加密儲存，含 timing-safe 簽章驗證
- ✅ **JSON 設定欄位** — 加新平台不用改 schema
- ✅ **平台能力矩陣** — 每平台支援的功能（文字、圖、檔、Rich Menu、廣播）一覽，程式碼層級已定義（`PLATFORM_CAPABILITIES`），目前未渲染成前端 UI
- ⚠️ 未列入原文件但已存在：Webhook 重放攻擊偵測、Webhook 速率限制、Webhook 安全稽核日誌 — 這是一套相當完整的安全層，先前版本文件完全沒提到

### 2. LINE LIFF 團隊綁定
- ✅ **QR Code 自動指派** — 客戶掃 QR → 自動進指定客服團隊
- ✅ **WebSocket 預通知** — 客戶完成加好友前，客服已看到「準備中」對話
- ✅ **歡迎訊息自動發** — 完成綁定後系統寄出
- ✅ **重新綁定處理** — 已存在客戶掃新 QR 自動 transfer 團隊（此邏輯實際位於 `/welcome` 端點；原始 `follow` webhook 不會覆蓋已存在的團隊指派）

### 3. 對話管理系統
- ✅ **即時對話處理** — WebSocket 推送
- ✅ **狀態流轉** — `active` / `assigned` / `pending` / `in-progress` / `waiting` / `closed`。`closed` 可由 `POST /api/conversations/:id/close`、`/reopen` 與 bulk 的 `close` / `reopen` 寫入，客戶下一則來訊自動重開；每晚 cron 另會自動結案閒置對話（`AUTO_CLOSE_IDLE_DAYS`，預設 14 天，0 停用）。
- ✅ **團隊指派** — v4 起為團隊指派（個人指派已退場）
- ✅ **跨團隊轉移** — 自動寫入 `conversationTransfers` 表保留歷史
- ✅ **已讀 / 未讀為每位客服獨立** — 2026-08-31 起由 `conversation_read_states` 表承載（migration 0060、[ADR 0004](adr/0004-per-agent-conversation-read-state.md)）。此前 `conversations.last_read_at` / `marked_unread_at` 是整列共用的單一儲存格，一位客服開啟對話就清掉所有人的未讀徽章，手動標記未讀則會在其他所有人身上點亮徽章；現在未讀徽章是個人工作佇列。舊欄位保留未 DROP 以維持單指令回滾，是否移除的決策排在 2026-09-14 之後。
- ❌ **批次操作 ≤ 100 筆 / 次** — `/api/conversations/bulk` **沒有任何筆數上限**；100 只是內部 D1 參數安全邊界，ID 會拆成多次 D1 往返處理。批次中只要有一筆不在可見範圍，整批回 403。

### 4. 訊息核心引擎
- ✅ **訊息讀寫** — 經 `/api/customer-conversations/:id/messages`（主要路徑）與 `/api/conversations/:id/messages` 系列（列表、發送、搜尋、編輯、收回）；`/api/messages` 只剩匯出端點。schema 有 `replyToMessageId` + `threadId`
- ⚠️ **訊息撤回** — deadline 限制確實存在，但不是「軟刪除」：撤回會直接把 `content` 欄位覆寫成固定的撤回提示文字，原始內容不可回復，比較接近「內容抹除」而非軟刪除
- ⚠️ **搜尋** — 只有對話內搜尋（`GET /api/conversations/:id/messages/search`）；跨對話搜尋端點已於 2026-12-01 刪除
- ⚠️ **匯出** — 已支援 **JSON / CSV / TXT** 三種格式（TXT 為後續新增，原文件未列），有 5000 筆匯出上限（原文件未列）
- ✅ **附件** — 上傳到 R2，並產生時效性簽章 URL（實作方式是自訂 HMAC 簽章的 Worker 代理網址，功能等效但不是原生 S3 風格 presigned URL）

### 5. 撤回窗口（延遲送出）
- ⚠️ **延遲秒數** — 單一全域系統設定 `advanced.recallWindowSeconds`，可選 `0 / 5 / 10 / 15 / 30 / 60 / 120 / 300` 秒（0 = 關閉），**沒有逐則訊息覆蓋**（`src/services/recall-window-config.ts`）。舊的延遲訊息 HTTP API 已於 2026-12-01 刪除。
- ✅ **真撤回** — `DelayedMessageBuffer` DO（綁定 `DELAYED_MESSAGE_SCHEDULER`）以 Alarm 排程，撤回時直接從佇列取消（LINE 無 unsend API，已送達的 LINE 訊息會明確拒絕撤回；Facebook 走 Graph API 刪除）
- ❌ **重新排程** — 沒有改期端點，DO 只支援 `/schedule /cancel /status /list /dlq /metrics`。要改時間只能取消後重新送一則新訊息。
- ✅ **稽核** — 撤回寫入 `message_recall_logs`
- 補充：撤回窗口緩衝**只對 LINE 客戶生效**（`message-service.ts` 中 `customer.platform === 'line'` 才走 DO）

### 6. 多渠道通知系統
- ❌ **多通道遞送「WebSocket / Email / Push 並行」** — Email、Push adapter 都是純模擬（隨機成功率），不會真的送出。模組內建的 WebSocketAdapter 僅為相容保留。**實際上唯一會送達的通道是應用內 WebSocket，而且是靠另一套完全獨立的 DO 廣播機制，不是這個「多通道 adapter」系統本身在運作。**
- ✅ **多種類型** — 共 10 種類型（`priority_changed` 已於 2026-08-04 移除）
- ❌ **三級優先級「low / normal / high，high 走快速通道」** — 實際是**四級**：`low / normal / high / urgent`。且 high 並沒有任何「快速通道」邏輯，priority 目前只是儲存用的中繼資料。
- ✅ **未讀計數** — 鈴鐺顯示總計；`NotificationList.vue` 依類型顯示 `byType` 的總數與未讀數
- ❌ **系統公告 / 手動建立通知** — 對應 HTTP 端點已於 2026-12-01 刪除；通知只由伺服器端觸發器（`src/utils/notification-trigger.ts`）建立
- ✅ **自動過期** — 每晚 cron 刪除已過期且超過 30 天的通知（每次最多 5000 筆）

### 7. 認證與權限
- ✅ **JWT 雙令牌** — access 2h、refresh 7d，自動刷新
- ✅ **多團隊 JWT 編碼** — `primaryTeamId` + `allowedTeamIds[]` + `teamRoles{}` 都在 token
- ✅ **2 層系統角色** — `Admin` / `Agent`（v4 簡化，移除 `team` 系統角色）
- ✅ **3 層團隊角色** — `Member` → `Lead` → `Supervisor`
- ✅ **多種雜湊相容** — bcrypt / PBKDF2 / SHA256（漸進遷移，登入時自動升級舊雜湊）
- ❌ **失敗鎖定「5 次失敗鎖 15 分鐘」** — 這個帳號鎖定機制**實際不存在**。程式碼裡確實有一個數值完全相符的設定物件（`maxLoginAttempts: 5, lockoutDuration: 900`），但從未被匯入使用，是死程式碼。實際生效的是另一套機制（2026-10-27 起）：**同一個 email 從同一個 IP，5 分鐘內限 15 次**，加上**同一個 email 不分 IP，15 分鐘內限 300 次**的滑動視窗速率限制（不分成功失敗都計數）；30 天內曾成功登入該帳號的 IP（依 `CF-Connecting-IP`）不受第二層限制。
- ✅ **強制改密碼流程** — 含臨時 token（30 分鐘效期，明確擋掉正常 API 存取）

### 8. 即時協作功能
- ❌ **「1000+ 併發、P95 < 500ms」** — 這是設計目標，**不是已驗證的上線數據**，而且被專案自己僅有的一份壓測報告推翻：`docs/history/reports/websocket/WEBSOCKET_LOAD_TEST_REPORT_2025-10-08.md` 實測只測到 **100** 併發，P95 量到 **1795ms**（超出目標 3.5 倍）。目前沒有任何 1000 併發的測試紀錄。引用效能數字前請先看該份報告，不要直接引用本節目標值。
- ✅ **打字狀態廣播** — 自動排除送出者
- ❌ **線上狀態管理「online / away / busy / offline + 自訂 metadata」** — 型別定義與 API 介面都支援這 4 種狀態與 metadata，但 DO 端的實際處理函式**直接忽略**傳入的 status 與 metadata，只會維護「上線／離線」二元狀態，沒有 away/busy，也沒有 metadata 持久化。
- ✅ **對話房間管理** — 每對話獨立 DO，含 viewers 名單
- ✅ **多分頁同步** — 同帳號多分頁不衝突（WebSocket 為主要更新路徑，只有次要的 D1 輪詢備援才需要分頁互斥鎖）
- ✅ **跨設備一致性** — DO 提供強一致狀態

### 9. 檔案附件系統
- ⚠️ **多格式支援，依類型不同上限** — 依類型的上限常數（`constants/file-config.ts`）存在，但驗證服務也有依「平台」的規則集（Admin 50MB），兩者如何互動本次未重新核對。
- ✅ **R2 雲端儲存** — 自動 3 次重試（`executeWithRetry`）
- ❌ **Presigned URL「預設 1 小時，可調」** — `presigned-url-service.ts` 的上傳 URL 為 15 分鐘；對外下載走 HMAC 簽章的 `/api/files/public/*` 與 `/api/files/download/:attachmentId`。
- ❌ **自動縮圖「200×200 80% JPEG」** — **完全沒有實作**。相關設定確實存在，但 `generateThumbnail()` 直接回傳原始檔案網址，沒有任何影像處理程式碼。
- ❌ **EXIF 自動清理** — **完全沒有實作**。只是把 EXIF 從內部 metadata 物件裡排除顯示，上傳到 R2 的原始位元組完全沒有處理，圖片裡的 EXIF（若有）原封不動存進雲端。
- ⚠️ **JWT 存取控制 + 軟刪除** — JWT 權限檢查是真的，但**不是軟刪除**：`file_attachments` 資料表沒有 `deletedAt` 欄位，刪除是直接硬刪除 DB 紀錄 + R2 物件。

### 10. 團隊管理模組
- ✅ **完整成員 CRUD**（刪除為硬刪除，`/restore` 端點已移除，若其他文件仍寫軟刪除/還原成員，那份也是過時的）
- ✅ **多團隊歸屬** — 一人多團隊，可在不同團隊有不同角色
- ⚠️ **「Email + QR Code 邀請」** — QR Code / LIFF 綁定完整可用。**沒有 Email 邀請**：沒有 `team_invitations` 資料表，Email adapter 是模擬實作。新增成員是 admin 直接以 `POST /api/teams/members` 建立帳號並設密碼，再加入團隊。
- ✅ **批次成員操作** — ≤ 50 / 次
- ❌ **跨團隊整批轉移** — 端點已刪除；改以 `agent-teams` 的 join / leave 逐人調整
- ✅ **密碼策略** — `changeable` / `unchangeable` / `must_change`

### 11. 客戶管理
- ✅ **跨平台身分** — `(platform, platformUserId)` 唯一識別
- ✅ **完整客戶檔案** — 暱稱 / 頭像 / Email / 電話 / 自訂 metadata
- ✅ **客戶標籤系統** — 可貼多個標籤
- ✅ **歷史對話聚合** — `GET /api/customers/:customerId` 回傳客戶與可見的對話
- ❌ **多維度篩選** — `services/customer-search.ts` 有平台 / 團隊 / 標籤 / Email / 電話篩選，但 `GET /api/customers` 不接受任何篩選參數，只回傳可見範圍內的全部客戶

### 12. 自動回覆系統
- ❗**目前僅支援 LINE**（原文件完全沒提到平台限制）：引擎的送出路徑寫死 `platform: 'line'`，Facebook 的事件處理流程完全沒有串接自動回覆。若要對 Facebook 客戶啟用自動回覆，這是尚未開發的部分，不是設定問題。
- ⚠️ **觸發類型** — 實際的 `TriggerType` 只有 4 種：`welcome / keyword / off_hours / fallback`（原文件多列的 regex、訊息類型其實是關鍵字規則「內部」的條件類型 `ConditionType`，不是獨立觸發器；且原文件漏列了真實存在的 `fallback` 觸發器）
- ✅ **AND / OR 條件邏輯** — `matchMode: any | all`
- ✅ **動作鏈** — 文字 / 圖 / Flex Message 可串接，依 `sortOrder`
- ✅ **營業時間排程** — 每週各日獨立、含時區
- ✅ **全域 / 團隊範圍**
- ✅ **觸發稽核日誌** — 真實寫入 D1，非僅 console 輸出

### 13. 報表與分析系統
- ❌ **業務分析** (analytics) — analytics 模組已於 2026-12-01 刪除；儀表板數字來自 `/api/dashboard/*` 與 `/api/system/stats`
- ❌ **「20+ 報表類型，JSON / CSV / Excel / PDF / HTML」** — 這是本文件中誤導程度最高的宣稱。程式碼裡確實**宣告**了 24 種報表類型，但**只有 3 種真的能產出結果**，其餘一律回傳「Unsupported report type」錯誤。而且能產出的 3 種裡，也**只有 JSON / CSV 真的序列化**——Excel / PDF / HTML 沒有任何對應函式庫（無 exceljs、無 puppeteer），要求這幾種格式會被靜默降級成 JSON。**目前實際可用的報表類型是 3 種**（`conversation_summary`、`agent_performance`、`message_statistics`）。
- ❌ **報表排程「daily / weekly / monthly + Email 寄送」** — cron 會處理 `scheduled_reports` 中到期的排程（頻率型別另含 `quarterly`），但建立 / 管理排程的 HTTP 端點已刪除，且排程流程不寄 Email。
- ❌ **預覽** — 預覽端點已於 2026-12-01 刪除
- ❌ **自訂查詢與匯出** — **完全是假的**：`executeCustomQuery` 直接回傳寫死的 `{}`；`generateExportFile` 回傳一個寫死的假網址 `https://example.com/export/file.csv`，兩者都是尚未實作的 stub。
- ⚠️ **時區支援 台北/UTC/紐約/倫敦** — 設定常數裡的字串跟宣稱一致，但這是死程式碼——驗證邏輯從未強制檢查，排程資料表的 timezone 欄位也從未被讀寫。
- ❌ **百分位計算「P50 / P95 滾動視窗」** — 百分位計算本身是真的（甚至有兩套實作），但是固定、不重疊的時間區間批次聚合，不是滾動視窗（rolling window），程式碼裡完全沒有滑動視窗的邏輯。

### 14. 系統管理與營運
- ✅ **系統 KPI 儀表板** — 今日訊息、線上客服、回應時間、滿意率，皆為真實 D1 查詢
- ⚠️ **API 監控** — `GET /api/system/api-status`（admin）提供基礎設施探測與渠道檢查；每端點指標的 `MetricsCollectorDO` 已移除（migration v7）
- ⚠️ **斷路器** — 只涵蓋 **WebSocket DO 的派送**（`src/services/websocket-circuit-breaker.ts`），不是一般 HTTP 流量的斷路器；手動開啟 / 重置的 HTTP 端點已刪除，狀態只由 `GET /api/monitoring/health` 回報。
- ⚠️ **稽核日誌「所有動作完整可追溯」** — 角色可見性是真的，但覆蓋範圍其實只有約 20 個特定的寫入操作點，不是「所有動作」（沒有讀取記錄、沒有系統設定變更、沒有備份/監控管理員操作）。另外 `src/enterprise/audit-logger.ts` 的 `EnterpriseAuditLogger` 沒有被引用，是閒置程式碼。可逆的紀錄可由 admin 透過 `POST /api/activities/:id/restore` 復原。
- ⚠️ **資料庫管理「備份、還原、快取清除」** — 備份可用：`/api/data/backup`（admin）把 D1 dump 到 R2，另有每日 GitHub Actions 備份（`.github/workflows/backup.yml`）。**沒有還原端點**（還原步驟見 `docs/operations/BACKUP_AND_RESTORE.md`），也沒有一般性的快取清除端點。
- ✅ **Web Installer** — 獨立專案，位於 repo 根目錄 `web-installer/`（`backend/` + `frontend/`）

---

## 與舊描述（8 模組）對照

| 你原描述 | 現實對應 |
|---------|---------|
| 1. 多渠道整合模組 | §1 多渠道 + §2 LIFF |
| 2. 對話管理系統 | §3 對話 + §4 訊息 |
| 3. 延遲訊息系統 | §5 撤回窗口 |
| 4. 企業級認證與權限 | §7 認證權限 |
| 5. 即時協作功能 | §8 即時協作 + §6 通知 |
| 6. 檔案附件系統 | §9 檔案 |
| 7. 團隊管理模組 | §10 團隊 + §11 客戶 |
| 8. 系統管理功能 | §13 報表分析 + §14 系統營運 + §12 自動回覆 |

> 你原本 8 段描述大致對齊系統能力**主軸**，但缺少：自動回覆、客戶檔案管理、報表、稽核日誌、LIFF QR 預通知、檔案能力細節等。本文件補齊。

---

## 程式碼規模

| 項目 | 數值 |
|------|------|
| 後端模組 | **21 個**（`src/modules/`，2026-12-01） |
| HTTP 路由 | 176 行路由表 / 157 個實際端點（`docs/reference/api/ROUTE_TABLE.md`，2026-12-01） |
| Durable Objects | 9 個綁定（`wrangler.toml`） |
| 前端 Vue Views | 20 個（`frontend/src/views/*.vue`，數字會隨開發變動，建議定期用 `ls` 覆核） |
| Pinia Stores | 13 個（`frontend/src/stores/`） |
| 後端測試 | 247 檔、2,508 個測試（`bun run test:backend:ci`，2026-12-01） |
| 前端測試 | 254 檔、3,810 個測試（`cd frontend && bun run test:run`，2026-12-01） |

---

## 文件導引

- **系統總覽圖（視覺版）** → `docs/MASTER_USER_FLOW.html` — 本文件的一頁式流程圖對照版，見下方〈與 MASTER_USER_FLOW.html 的同步規則〉
- **模組手冊** → `docs/modules/INDEX.md`
- **系統現況快照** → `docs/CURRENT_STATUS.md`
- **架構設計** → `docs/architecture/`
- **API 路由總表** → `docs/reference/api/ROUTE_TABLE.md`
- **維運（備份還原等）** → `docs/operations/`
- **Claude Code 開發指引** → `CLAUDE.md` + `docs/claude/`

## 與 README.md 的分工

本文件是功能狀態的**單一事實來源**，逐項標註 ✅/⚠️/❌。`README.md` 不再重複維護一份平行的功能清單或精準對照表——它只放專案簡介、安裝部署、常見問題，功能細節一律連結回這裡。若兩份文件的功能描述出現不一致，以本文件為準，並回報給維護者更新 README 的連結或摘要。

## 與 MASTER_USER_FLOW.html 的同步規則

`docs/MASTER_USER_FLOW.html` 是本文件的**下游衍生視圖**，不是第二個事實來源。它把本文件的 14 模組狀態壓成一張四角色（客戶端 / 客服 / 團隊主管 / Admin）流程圖，並且**刻意把 ⚠️ / ❌ 落差直接畫進圖裡**——一張畫得比實際完整的流程圖，對內會誤導開發、對外會變成過度承諾。

**何時要同步**：本文件任一項的 ✅ / ⚠️ / ❌ 標記變動，且該項已出現在圖上時。純文字補充（新增說明、修錯字）不需要動圖。

**圖上目前硬編了這些落差標記**，改狀態時直接 grep 字串定位：

| 對應章節 | HTML 內的字串 | 位置 |
|---------|--------------|------|
| §1 多渠道整合 | `Facebook 送訊路徑尚未接通` | 系統管理 Portal › 渠道與整合設定 |
| §1 多渠道整合 | `送訊路徑未接通` | 第三方服務 › Facebook Graph API |
| §5 撤回窗口 | `全域設定 0 / 5 / 10 / 15 / 30 / 60 / 120 / 300 秒` | 客服 Portal › 延遲訊息與撤回 |
| §3 / §10 / §13 | `實際僅 admin`、`僅 admin` | 團隊主管 Portal 三個流程組 |
| §12 自動回覆 | `目前僅 LINE 生效` | 客戶端 › 自動回覆流程 |
| §13 報表分析 | `報表實際可產出 3 種類型（僅 admin）` | 團隊主管 Portal › 品質與分析 |
| §1 / §5 / §6 / §13 | 頁尾「備註 — 現況與已知落差」六條 | `<section class="notes">` 第三張卡 |

**同步時一併做的兩件事**：

1. 更新頁首版本框（`class="vbox"`）的版本號與日期，以及頁尾 `class="foot"` 的同一組數字——兩處要一致。
2. 若動到的是**流程結構**（新增模組、角色權限改動、新渠道上線）而不只是狀態標記，改完用瀏覽器在 1680px / 900px / 390px 三個寬度各看一次；版面是 flex/grid 重排，新增節點可能撐破所在的流程列。檔案零外部相依，直接 `open docs/MASTER_USER_FLOW.html` 即可。

**若需要對外版本**（提案、客戶簡報）：另存一份拿掉 ⚠️ 標記的副本，不要就地改這份——這份的用途就是給內部看真實狀態。

### 線上可分享版本

同一份圖另有一個 Artifact 連結（預設私有，需在頁面上自行分享）：
<https://claude.ai/code/artifact/03d45594-dcc7-4dbc-9a9f-c5859b279110>

它**不是**另一份要手工維護的檔案，而是從 `docs/MASTER_USER_FLOW.html` 去掉外層 `<!doctype>` / `<html>` / `<head>` / `<body>` 後發佈的同一份內容（Artifact 執行環境會自己補外殼）。改完 HTML 要更新線上版時，重新產生 body-only 變體再以**同一個 URL** 發佈即可，網址不會變：

```bash
# 產生 body-only 變體（保留 <title> 與 <style>，去掉文件外殼）
BODY=$(grep -n '^<body>' docs/MASTER_USER_FLOW.html | cut -d: -f1)
END=$(grep -n '^</body>' docs/MASTER_USER_FLOW.html | cut -d: -f1)
STYLE_END=$(grep -n '^</style>' docs/MASTER_USER_FLOW.html | cut -d: -f1)
{ sed -n "6,${STYLE_END}p" docs/MASTER_USER_FLOW.html;
  sed -n "$((BODY+1)),$((END-1))p" docs/MASTER_USER_FLOW.html; } > /tmp/master-user-flow.html
```

配色在 Artifact 內是三態的（明確亮色 / 明確暗色 / 跟隨系統），所有顏色都走 `:root` 的 token，暗色區塊只覆寫 token、不直接宣告元件顏色。新增顏色時請沿用這個規則，否則在「跟隨系統」狀態會出現一個主題的文字疊在另一個主題的底色上。
