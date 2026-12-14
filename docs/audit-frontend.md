# 前端效能評估

以 0741901 的本機檔案核對索引結果。以下為靜態分析與建置產物量測，尚未量測使用者裝置上的延遲、實際傳輸量或 API 次數。

## 優先修正對話清單切換時的重新掛載

`frontend/src/App.vue:3,55–70` 用路徑、整份 query 與計數器組成 router-view 的 key。`frontend/src/views/ConversationsTable.vue:365–378` 在切入或離開待檢視清單時透過 router.replace 改寫 view，同時已有監聽器同步狀態。當 query 改變，整個頁面會重新建立，重跑載入標籤、計數與 loadWithCache 的掛載流程（609–627 行）。快取可能攔下部分請求。從待檢視切至另一個非預設頁籤時，重新掛載也可能把選擇重設為 open。

建議先只對 /conversations 忽略 key 中的 view，保留其他頁面既有行為。用 Playwright 依序切換各頁籤、操作上一頁與下一頁並直接開啟 ?view=stale。驗收時記錄掛載次數、清單查詢條件、焦點與篩選值，確認同一路徑切換 view 不再觸發額外掛載，資料仍正確更新。

## 其次處理對話詳情的載入量

在 frontend 以 `bun run vite build --manifest --outDir <新暫存目錄>` 產生正式模式資產。移除 PowerShell 輸出管線後重跑，Vite 8.4.2 成功轉換 1,820 個模組並以代碼 0 結束。未執行 vue-tsc 或測試。依 manifest 遞迴追蹤 imports，合併 CSS 並依檔名去重，逐檔使用 Bun 的 node:zlib gzipSync 加總。下列路由各自扣除入口已包含的檔案，不計動態匯入、圖片、字型與 API。

| 靜態載入範圍 | 檔案數 | 原始 bytes | gzip bytes |
|---|---:|---:|---:|
| index.html 入口所引用的 JS 與 CSS | 28 | 494,302 | 153,605 |
| 登入增量 | 6 | 31,603 | 10,864 |
| 對話清單增量 | 22 | 257,783 | 77,459 |
| 對話詳情增量 | 20 | 611,286 | 169,216 |
| 團隊管理增量 | 25 | 427,028 | 121,834 |

`frontend/src/views/ConversationDetail.vue:295–301,350,366–367` 靜態匯入並一直掛載 ExportDialog。沿用搜尋元件的 defineAsyncComponent，加上 v-if 在首次開啟才掛載，若需要保留表單則首次開啟後保留實例。先驗證初次開啟時 show 已為 true 的初始化行為。比較改動前後的詳情增量與首次開啟延遲，再決定是否保留。`frontend/src/services/pdfExportService.ts:309–310` 已動態載入 jsPDF 與 html2canvas，不能將兩者的大小算成這項修改的節省量。

## 最後合併活動時間軸的計時器

`frontend/src/components/activity/ActivityTimeline.vue:4–19` 逐筆建立項目。`frontend/src/components/activity/ActivityTimelineItem.vue:155–156,188–210,274–284` 每筆都啟動一個每分鐘計時器，包含不可還原項目，卸載時會清除。建議父層共用 `frontend/src/utils/visibleInterval.ts:23` 的 createVisibleInterval，僅在有時效的項目存在時啟用。讓子元件按需讀取共用時間，避免所有項目每分鐘都更新 props。以 Vitest 假時鐘驗證 100 筆項目最多一個計時器、切回頁面立即校正還原期限、卸載後歸零。
