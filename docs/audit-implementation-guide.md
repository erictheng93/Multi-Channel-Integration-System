# 優化實作指引

依 2026-12-14 的程式碼核對結果排序。每一步獨立成一個 commit，各自可回退。
每步的「驗收」就是完成後稽核會檢查的項目。

通用規則：

- 只用 Bun；commit 不加 Claude 署名。
- 每步結束跑 `bash scripts/check.sh`（或對應的 backend / frontend 子集）。
- 不部署。部署另行決定，且前端只能走 `bun run deploy:pages`。

---

## 步驟 1：移除未鎖版的 `only-allow`

**問題**：兩份 `package.json` 的 `preinstall` 是 `bunx only-allow bun`，`only-allow` 不在任何 `bun.lock` 內，每次安裝（含 CI）都下載未鎖版程式碼執行。

**改法**：`package.json:12` 與 `frontend/package.json:13` 的 `preinstall` 都換成這一行，不另開腳本檔：

```json
"preinstall": "bun -e \"if(!(process.env.npm_config_user_agent||'').startsWith('bun')){console.error('Use bun install (Bun only)');process.exit(1)}\""
```

已在暫存目錄實測：`bun install` 通過，`npm run preinstall` 印出訊息並失敗。

**驗收**

- `grep -rn only-allow package.json frontend/package.json` 無結果。
- 根目錄與 `frontend/` 的 `bun install --frozen-lockfile` 都成功，兩份 `bun.lock` 無變動。
- 根目錄 `npm run preinstall` 以非零結束。

---

## 步驟 2：客戶清單端點（範圍已縮小）

**問題**：`GET /api/customers` 寫死取最新 100 筆（`src/utils/database.ts:413`），再於記憶體內過濾權限（`src/modules/customer/handlers/customer-main.ts:231`），且忽略呼叫端送的 `pageSize=200`（`shared/api-contracts/exports.ts:85`）。

**實際影響比原計劃小**：

- 本地鏡像 571 位客戶的 `source_team_id` 全為 NULL，權限過濾目前不會濾掉任何人。
- 唯一的前端呼叫者是 `ExportDialog` 的客戶下拉選單，而它只在沒有 `conversationId` 時顯示；會這樣用的 `frontend/src/views/ConversationList.vue` 沒有被路由或任何元件引用。使用者目前碰不到這個 bug。
- 但從 `ConversationDetail` 開啟匯出對話框時，仍會白打一次這個端點。

**改法**

1. `frontend/src/components/conversation/ExportDialog.vue` 的 `loadFilterOptions`：有 `props.conversationId` 時直接返回，不呼叫 `getExportCustomers()`。
2. `getAllCustomers`（`src/utils/database.ts:411`）加一個可選的可見團隊參數，把條件放進 `WHERE`：非管理員為 `source_team_id IS NULL OR source_team_id IN (allowedTeamIds)`；`allowedTeamIds` 為空時只留 `IS NULL`，不要把空陣列丟給 `inArray`。
3. handler 讀 `pageSize` 查詢參數，限制在 1 到 200，預設 100，傳給 `getAllCustomers`；刪掉記憶體過濾和那段「follow-up pagination redesign」註解。
4. `canAccessCustomer` 保留，其他三處（單筆查詢、更新）還在用。
5. 更新 `tests/integration/handlers/customer-main.integration.test.ts`，並補一個測試：非管理員拿得到共用池與自己團隊的客戶、拿不到別隊的客戶，且別隊客戶不佔 `pageSize` 名額。

**不做**：為 571 筆客戶做分頁或搜尋式選單、游標分頁（`audit-backend.md` 的建議）。選單目前沒有入口，等它真的要上線再做。

**驗收**

- handler 內不再有 `.filter(... canAccessCustomer ...)`。
- `pageSize=200` 時回傳上限為 200；`pageSize=9999` 被限制在 200。
- 新測試存在且通過；`bun run build` 通過。
- 從對話詳情開啟匯出對話框，Network 面板沒有 `/api/customers` 請求。

---

## 步驟 2b：刪除 `ConversationList.vue` 與它獨佔的程式碼

**決策：刪除。** `/conversations` 自 2025-08-29（`b950ca4b`）起改由 `ConversationsTable.vue` 提供，舊的卡片式清單頁從那時起就沒有路由。它沒有單元測試檔：`tests/unit/views/ConversationList.test.ts` 不存在，只剩兩份描述它的過期報告。

**隨之消失的功能**：跨對話的批次匯出（依客戶、客服篩選）。`ConversationsTable` 沒有匯出按鈕，所以這個入口已經消失 15 個月；現在只能從對話詳情匯出單一對話。`ExportDialog` 的批次模式（`v-if="!conversationId"` 的兩個選單）與後端匯出路由保留不動，之後要恢復只需在 `ConversationsTable` 加一顆按鈕。

**刪除清單**（都只被 `ConversationList.vue` 或彼此引用，已逐一 grep 確認）

| 檔案 | 同時要改 |
|---|---|
| `frontend/src/views/ConversationList.vue` | `tests/visual-regression/css/sfc-apply-resolution.test.ts` 的 `EXPECTED_SFCS` 移除該行 |
| `frontend/src/components/conversation/ConversationCard.vue` | `components/conversation/index.ts` 第 2 行的 export |
| `frontend/src/components/ui/SmartVirtualScrollList.vue` | 無 |
| `frontend/src/components/conversation-list/ConversationHeader.vue` | `conversation-list/index.ts` 的 export |
| `frontend/src/components/conversation-list/CacheStatusIndicator.vue` | 同上；`EXPECTED_SFCS` 移除該行 |
| `frontend/src/components/conversation-list/SyncStatusIndicator.vue` | `conversation-list/index.ts` 的 export |
| `frontend/src/composables/conversation/useConversationListController.ts` 與其測試 | `composables/conversation/index.ts` 第 13 行 |
| `frontend/src/composables/conversation/useConversationVirtualScroll.ts` 與其測試 | `composables/conversation/index.ts` 第 17 行 |
| `frontend/tests/TEST_COMPLETION_REPORT.md`、`TEST_COVERAGE_ENHANCEMENT_REPORT.md` | 無 |

**保留**：`conversation-list/ConversationFilters.vue`（`ConversationsTable` 在用）、`SkeletonLoader.vue`（像素回歸測試在用）、`components/conversation/ConversationHeader.vue`（對話詳情用的是這個，跟上表同名不同檔）。

**只刪這一層。** 上表的檔案刪掉後，可能有更深一層的 composable 變成無人引用（例如 `useConversationCache`）。不要在這個 commit 追下去，稽核時我再列出來另案處理。

**驗收**

- 上表檔案都不存在；`grep -rn "ConversationList.vue\|ConversationCard\|SmartVirtualScrollList\|useConversationListController\|useConversationVirtualScroll\|CacheStatusIndicator\|SyncStatusIndicator" frontend/src frontend/tests` 只剩 `assignmentTestUtils.ts:275` 的一個字串。
- `bun run type-check`、`bun run lint`、`bun run test`、`bun run build` 全過；`sfc-apply-resolution.test.ts` 通過。
- 對話列表與對話詳情頁面正常。

---

## 步驟 3：`router-view` 的 key 與 ExportDialog 延遲載入

### 3a. `router-view` key

**問題**：`frontend/src/App.vue:58` 的 key 是 `path + JSON.stringify(query) + 計數器`，任何 query 變動都讓整頁重新掛載。受影響的實際情境：

- 對話列表切進、切出「逾期待回覆」頁籤（`ConversationsTable.vue` 的 `selectView` 會改 `?view=stale`）。
- `ChannelManagement.vue:620` 在 Shopee 授權回跳後用 `router.replace` 清掉 query，等於整頁掛載兩次。

**改法**：`<router-view :key="route.path" />`，刪掉 `routeChangeCounter`、`routeKey` 和那個只負責遞增計數器與 debug log 的 `watch`。計數器只在 path 變動時遞增，path 本身已在 key 裡，是多餘的。

`audit-frontend.md` 建議只對 `/conversations` 忽略 `view`、其他頁面保持原樣。這裡選擇全域改成 `route.path`：規則只有一條，而且順便修掉 Shopee 回跳的重複掛載。

已確認不依賴 query 重新掛載的地方：

- `ConversationsTable.vue` 已有 `watch(() => route.query.view)`。
- `NotificationList.vue:264` 只在掛載時讀 `?settings=1`，唯一的連結來自 `/profile`，path 不同，仍會重新掛載。
- `Login.vue` 只在模板裡讀 `$route.query.debug`，本身是響應式的。

**驗收**

- `App.vue` 內不再有 `routeChangeCounter` 與 `JSON.stringify(route.query)`。
- 在對話列表切換「逾期待回覆」頁籤：列表資料正確更新，頁面沒有整頁重新掛載（捲動位置、搜尋框內容保留）。
- 從「逾期待回覆」直接切到「已結案」或「全部」，停在所選頁籤，不會被重設回「處理中」（`audit-frontend.md` 指出的現有 bug）。
- 直接開啟 `/conversations?view=stale`、瀏覽器上一頁與下一頁，頁籤與資料一致。
- `/conversations/1` 切到 `/conversations/2` 仍重新掛載（path 不同）。
- `/profile` 點通知設定連結，設定對話框仍自動開啟。
- `bun run test`、`bun run type-check`、`bun run lint` 通過。

### 3b. ExportDialog 延遲載入

**問題**：`frontend/src/views/ConversationDetail.vue:350` 靜態 import `ExportDialog`，連帶把 `pdfExportService` 拉進對話詳情的 chunk。

**預期收益不大**：jsPDF 與 html2canvas 已在 `pdfExportService.ts:309–310` 動態載入，不算在這次節省內。省下的只有對話框本身（原始碼約 20 KB）與匯出服務。對話詳情目前的增量是 gzip 169,216 bytes（`audit-frontend.md` 的量測），以此為基準。

**改法**

1. 改成 `defineAsyncComponent(() => import('@/components/conversation/ExportDialog.vue'))`，寫法同該檔第 366 行。
2. 非同步元件一被渲染就會下載，所以要加一個「曾經開啟過」的旗標：第一次 `showExportDialog` 變 true 時設為 true，模板用 `v-if` 綁這個旗標。不要直接 `v-if="showExportDialog"`，那會切掉 Modal 的關閉動畫。

**驗收**

- `ConversationDetail.vue` 內沒有 `ExportDialog` 的靜態 import。
- `bun run build` 後，`ExportDialog` 與 PDF 匯出程式碼在獨立 chunk，對話詳情增量的 gzip 大小低於 169,216 bytes；用 `audit-frontend.md` 的同一方法量測並回報前後數字。
- 進入對話詳情時不下載該 chunk，第一次按匯出才下載；匯出四種格式仍可用，關閉動畫正常。

---

## 步驟 4：CI 供應鏈

**改法**

1. `.github/workflows/` 三個檔案共 33 處 `uses:`（8 個 action）全部固定到完整 commit SHA，行尾註解版本，例如 `actions/checkout@<40 位 SHA> # v4.x.y`。SHA 用 `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha` 查，不要手抄或憑記憶。
2. `.github/dependabot.yml` 加一個 `package-ecosystem: github-actions`、`directory: "/"`、每週的條目，讓 SHA 之後由 Dependabot 更新。
3. `ci-cd.yml` 的 `validate` job 在兩次 `bun install --frozen-lockfile` 之後各加一步 `bun audit`（根目錄與 `frontend/`）。目前兩邊都是 0 個弱點（329 與 429 個套件），直接加不會讓 CI 變紅。
4. 所有 `--frozen-lockfile` 保持不動。

**驗收**

- `grep -rnE 'uses: .*@v[0-9]' .github/workflows` 無結果；每個 SHA 都能在對應 repo 查到且與註解的版本相符。
- `dependabot.yml` 有 `github-actions` 條目。
- `validate` job 有兩步 `bun audit`。
- push 後 CI 全綠。

---

## 步驟 5：依賴精簡與更新

**依賴更新**：不另開「分批更新 18 項」的階段。Dependabot 已每週對兩個 lockfile 開 PR，逐個審、逐個合即可。每個 PR 檢查 lockfile diff 裡新增的間接依賴與安裝腳本。

**精簡直接依賴**（清單來自 `audit-replacements.md`，引用位置已重新 grep 確認）。一列一個 commit：

| 順序 | 移除 | 做法 |
|---|---|---|
| 5a | 根目錄 `@types/bcryptjs`、前端 `vite-bundle-analyzer` | 直接移除。`vite-bundle-analyzer` 在 repo 內除了 `frontend/package.json` 沒有任何引用。 |
| 5b | 前端 `lodash-es`、`@types/lodash-es` | 唯一的 import 在 `frontend/src/components/customer/TagSelector.vue:240`，改用 `frontend/src/utils/debounce.ts` 的 `debounce`。行為維持尾端觸發、500 ms，不順便加取消邏輯。 |
| 5c | 後端 `uuid` | 6 個檔案的 `uuidv4()` 改成 `crypto.randomUUID()`（先例在 `src/db/index.ts:150`）。11 個測試檔的 `vi.mock('uuid', …)` 改成 `vi.spyOn(crypto, 'randomUUID').mockReturnValue(…)`。不要為了方便 mock 另包一層函式。 |

5c 動到 17 個檔案，換來的只是少一個無間接依賴的小套件。排在最後；若測試改動比預期麻煩，可以放棄這一項，並在回報時說明。

`audit-replacements.md` 裡「需要先決定是否保留原行為」的四項（`tsx`、`vue-draggable-plus`、`jspdf`/`html2canvas`、`lunr`）全部不做：都要改變產品行為或重寫現成功能。

**驗收**

- 被移除的套件不在對應的 `package.json`；`grep` 在 `src/`、`frontend/src/`、`tests/`、`scripts/` 找不到它們的 import 或 mock。
- 前端 `bun.lock` 不再有 `@types/lodash`。
- 兩邊 `bun install --frozen-lockfile` 成功；`bash scripts/check.sh`、後端與前端測試、兩邊 build 全過。
- 5b：快速連續勾選標籤只送出一次 `update:modelValue`（用假計時器的測試）。
- 5c：`grep -rn "uuid" src --include='*.ts'` 只剩 `randomUUID`。

---

## 步驟 6：佇列，先量測再決定

**問題**：`src/modules/queue/handlers/line-message-queue.ts:52` 在一批（最多 10 筆）內逐筆 `await`，媒體下載會擋住同批後面的 `line_webhook_event`。實際延遲多少還沒有數據。

**第一階段（只量測）**：已在 `07cc1b8c` 完成埋點，每則 `line_webhook_event` 以 `console.info` 輸出 `metric: 'line_webhook_queue_delay'`、`delayMs`、`batchHasMedia`。用 `console.info` 是因為專案的 logger 在正式環境預設不輸出到 console。

**步驟 6a：部署前補強埋點**

`batchHasMedia` 不分先後：排在媒體前面的事件沒被擋到，也會標成 `true`，會稀釋差距，讓結論偏向「不用拆」。在同一個 log 物件多記兩個欄位：

| 欄位 | 內容 | 用途 |
|---|---|---|
| `mediaBefore` | 這則事件之前，同批是否已處理過 `media_processing`（含失敗的）。在迴圈外放一個布林值，進入媒體分支時設為 true。 | 真正被擋到的事件只有這一組。 |
| `attempts` | `message.attempts` | 重試過的訊息，`delayMs` 從第一次入列算起，會虛高，分析時要排除。 |

`batchHasMedia` 保留。新增的幾行跟該檔案一樣加分號。

驗收：

- `tests/unit/modules/queue/media-processing-queue.test.ts` 既有的量測測試更新為：批次 `[webhook, media, webhook]` 的兩則事件分別是 `mediaBefore: false` 與 `true`，且都帶 `attempts`。
- 測試用的假訊息補上 `attempts`（含 `line-webhook-fast-ack.test.ts` 的 `makeBatch`）。
- `bunx tsc --noEmit` 與 `bun run test:backend:ci` 通過。

**判斷**：只看 `attempts === 1` 的事件，比較 `mediaBefore: true` 與 `mediaBefore: false` 兩組的 `delayMs`。前者的 p95 比後者多出 2 秒以上才做第二階段，否則就此結束並移除量測 log。`mediaBefore: true` 的樣本太少（例如幾天內不到 100 筆）時，也視為不需要拆。

**第二階段（有必要才做）**：新增 `line-media-queue`（producer binding 與 consumer），媒體改送新佇列。舊佇列裡的 `media_processing` 分支保留，處理切換時還在途中的訊息。這不是 Durable Object migration，可以正常回退。

**驗收**：第一階段交付量測數字與結論；若做第二階段，`wrangler.toml` 的佇列設定、producer 呼叫點、consumer 分派都要對得上，且有測試涵蓋兩個佇列的分派。

---

## 另案項目

稽核時發現、不屬於原計劃範圍的後續工作。各自獨立，一項一個 commit。

**決定（2026-12-14）**：A 和 C 現在做，B 只刪三個 composable、保留 `SkeletonLoader.vue`。三項做完後再一起 push 與部署，遠端 CI 只需驗證一次。

### A. 延遲載入的 chunk 在部署後載入失敗

**問題**：前端部署後 chunk 檔名會換。還開著舊分頁的使用者觸發動態 import 時會失敗，而且沒有任何提示。受影響的有所有路由（`router/index.ts` 全是動態 import）、訊息搜尋，以及這一輪新增的匯出對話框。專案內沒有對應的處理：`router/index.ts:398` 的 `router.onError` 只寫 `console.error`，`main.ts` 的重新整理畫面只在應用程式啟動失敗時出現，`grep preloadError` 無結果。匯出對話框在這一輪之前是靜態載入，所以對它而言是新增的失敗情境。

**時機**：現在做，跟這一輪一起部署。它保護不了這一次部署：舊分頁跑的是舊程式碼，裡面沒有這個處理。它保護的是下一次以後的每次部署，所以越早上線越好。

**改法**：在 `frontend/src/main.ts` 監聽 Vite 的 `vite:preloadError` 事件，重新整理頁面。必須防止無限重整：用 `sessionStorage` 記一個時間戳，短時間內（例如 10 秒）已經重整過就不再重整，改為放行讓錯誤照常拋出。實作前先查 Vite 目前版本的文件確認事件名稱與行為。

**驗收**

- 有單元測試：第一次事件觸發重整，短時間內第二次不重整。
- 手動驗證：build 後開啟對話詳情，刪掉 `dist` 裡的 ExportDialog chunk，按匯出後頁面重新整理一次，不會循環。

### B. 第二層死碼

步驟 2b 刪除後，以下檔案在 `frontend/src` 內只剩 barrel export 引用，真正使用它們的只有各自的測試：

| 檔案 | 剩餘引用 | 決定 |
|---|---|---|
| `composables/conversation/useConversationCache.ts` | `composables/conversation/index.ts`、自己的單元測試 | 刪 |
| `composables/conversation/useConversationSort.ts` | 同上 | 刪 |
| `composables/conversation/useConversationSync.ts` | 同上 | 刪 |
| `components/ui/SkeletonLoader.vue` | 像素回歸測試的 harness（`tests/visual-regression/pixel/` 下 5 個檔案）與 `sfc-apply-resolution.test.ts` 的 `EXPECTED_SFCS` | 保留 |

**改法**：三個 composable 連同各自的單元測試與 `composables/conversation/index.ts` 的 export 一起刪，一個 commit。`useConversationFilters.ts` 要保留，`ConversationsTable` 在用。

**`SkeletonLoader.vue` 不刪的理由**：要動像素回歸的狀態清單與基準圖，換來的只是少一個小元件；它也是通用的 UI 元件，之後可能用得到。

刪除前重新 grep 一次，名單是 2026-12-14 的狀態。刪完再檢查是否又露出下一層，有的話只回報、不追下去。

**驗收**

- 三個檔案與其測試都不存在；`grep -rn "useConversationCache\|useConversationSort\|useConversationSync" frontend/src frontend/tests` 無結果。
- `SkeletonLoader.vue` 與像素回歸相關檔案無變動。
- `bun run type-check`、`bun run lint`、`bun run test`、`bun run build` 通過。

### C. 本指引檔的去留

**決定：commit。** 步驟 6 的判斷標準（比較哪兩組、門檻多少）要等部署後收幾天數據才用得到，到時候需要這份文件。它是純文件，pre-push 會走 docs-only 快速路徑。放在 A、B 之後 commit，讓稽核紀錄一併進版。

### D. 啟動失敗備援畫面的樣式

**問題**：`frontend/src/main.ts` 的 `startApp` 在 `catch` 內用內嵌樣式畫一個備援畫面（約第 139 到 164 行）。設計檢查標出它用 Arial；除此之外它也不符合設計系統：1px 硬邊框、8px 圓角、Material 風格的紅與藍、`100vh` 沒有 `100dvh` 配對。標題寫「應用程式載入中...」，但這個畫面只在啟動失敗時出現。這些都是這一輪之前就存在的，不是回歸。

**優先度低**：只有應用程式啟動失敗時才看得到。

**改法**：只改那幾行內嵌樣式與標題文字，結構不動。

- 必須維持內嵌樣式與寫死的色碼。這個畫面出現時樣式表可能沒載入，不能依賴 CSS 變數或 Tailwind 類別。
- 字體改系統字體堆疊：`-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Microsoft JhengHei", sans-serif`。
- 頁面背景 `#F2F2F7`；卡片白底、大圓角、`box-shadow: 0 4px 16px rgb(0 0 0 / 0.06)`，拿掉邊框。
- 標題 `#1C1C1E`，內文 `#58585D`，按鈕底色 `#0066CC`、白字、12px 圓角。不要用 `#8E8E93` 或 `#007AFF` 當文字色，對比不足。
- 高度寫 `100vh` 後再補一行 `100dvh`。
- 標題改成符合實際狀況的文字，例如「應用程式無法載入」。

**驗收**

- 設計檢查不再對 `main.ts` 回報 `overused-font`，且沒有為此新增任何忽略規則。
- 文字對比符合 WCAG AA（4.5:1）。
- 手動驗證：暫時讓 `startApp` 拋錯，畫面正常顯示、「重新整理」按鈕可用；驗證完還原。
- `bun run type-check`、`bun run lint`、`bun run test` 通過。

### E. `conversationSync.ts`

**問題**：另案項目 B 刪除後露出的下一層。`frontend/src/services/conversationSync.ts`（360 行，匯出 `ConversationSyncService` 與單例 `conversationSync`）在 `frontend/src` 與 `frontend/tests` 內沒有任何引用者，也沒有測試。

**決定：刪除。** 不急，可以跟下一次前端改動一起做。

**改法**

1. 刪除前重新 grep `conversationSync` 與 `ConversationSyncService`，確認仍無引用。名單是 2026-12-14 的狀態。
2. 刪除該檔案。
3. 根目錄 `CLAUDE.md` 的 Architecture 一節寫著 Frontend services 包含「conversation sync」。它是 `frontend/src/services/` 裡唯一的同步服務，刪除後把那幾個字拿掉。`docs/history/` 下有 5 份舊文件提到它，那些是歷史紀錄，不用改。
4. 刪完再檢查是否又露出下一層，有的話只回報、不追下去。

**驗收**：檔案不存在；兩個名稱在 `frontend/` 內 grep 無結果；`bun run type-check`、`bun run lint`、`bun run test`、`bun run build` 通過。

---

## 從原計劃移除的項目

| 項目 | 原因 |
|---|---|
| Durable Object 無效喚醒 | 5 分鐘喚醒是 F13 安全修正的權限複查。`createCustomerSession` 沒有任何呼叫者，「只有客戶端連線」的情境不存在。 |
| TypeScript 7 遷移 | 後端已在 TS 7。前端卡在 vue-tsc 與 typescript-eslint 上游，`CLAUDE.md` 與 Dependabot ignore 已記錄。 |
| 活動時間軸共用計時器 | 每筆一個 60 秒計時器，成本可忽略。 |
| Hono 5 評估 | 未查證是否已發布；現用 `^4.13.24`。有需要時獨立評估。 |

## 完成後請提供

- 每一步對應的 commit hash。
- 步驟 3b 的 chunk 大小前後數字。
- 步驟 5c 是否完成。
- 任何偏離本指引的地方與原因。

## 稽核紀錄

2026-12-14：步驟 1 到 6（第一階段）共 9 個 commit（`2b2927dd` 到 `07cc1b8c`）稽核通過。獨立重跑後端 2,558 項、前端全部測試、兩邊 frozen install、type-check、lint、build 均通過；33 處 Action SHA 逐一向 GitHub 查證相符；對話詳情增量由 169,227 降到 162,111 bytes。未重跑 Playwright，遠端 CI 與正式環境未驗證。

2026-12-14：步驟 6a（`5f64d064`）稽核通過。`mediaBefore` 在媒體分支的 `await` 之前設定，含失敗的媒體，每批重置；`attempts` 取自 `message.attempts`。獨立重跑 `tsc` 與後端測試 2,558 項通過。

2026-12-14：另案項目 A（`c9b3457b`）、B（`c83f61f5`）、C（`7953c30a`）稽核通過。13 個 commit 已 push，`7953c30a` 的遠端 CI 全綠，含兩步 `bun audit` 與固定 SHA 的 action。Worker 與 Pages 正式環境均為 `7953c30a`，線上入口 JS 內含 A 的處理程式碼。未重跑前端測試與 Playwright，採用遠端 CI 結果。

2026-12-14：另案項目 D（`0602b5bd`）、E（`10e43ee5`）稽核通過。D 只改備援畫面的內嵌樣式與標題；E 刪除 `conversationSync.ts` 並更新 `CLAUDE.md`，兩個名稱在 `frontend/` 內無殘留。獨立重跑前端 type-check、lint、build 與 3,675 項測試通過。對比度與畫面外觀採用實作方的 Playwright 結果，未另行量測。這兩項只動前端，部署只需 Pages。

尚未完成：

- 步驟 6 的數據收集與判斷。量測寫在 Workers Logs，保留天數有限，要在保留期內取出分析。
- A 在正式站的真實情境未驗證：正式站對不存在的 chunk 回 200 加 HTML，不是 404。下次前端部署時留一個舊分頁按匯出，確認會自動重整。
