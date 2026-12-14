# 第三方依賴精簡評估

以 Git 版本 `0741901e` 的兩份 package.json、兩份 bun.lock、MCP 匯入搜尋及本機字串比對為依據。以下路徑以專案根目錄為準。先做前三項可移除 **5 個直接依賴**（執行期 2、開發期 3），預計連帶移除 1 個間接依賴。此為靜態推估，尚未重新解析鎖檔或測量產物大小。

## 建議分三次提交

| 順序 | 依賴與證據 | 具體做法與驗收 |
|---|---|---|
| 1 | 根目錄 `@types/bcryptjs`（package.json 第 121 行）及前端 `vite-bundle-analyzer`（frontend/package.json 第 114 行） | 前者的本機套件描述明列為空殼，bcryptjs 3.0.3 本身有型別。後者在專案腳本與設定未見引用，效能設定實際使用 `rollup-plugin-visualizer`（frontend/vite.config.performance.ts 第 4 行）。移除兩個開發依賴，保留 bcryptjs 與 visualizer。驗證兩端建置、密碼相關測試及分析報告。若團隊另有外部分析指令，先確認其依賴。 |
| 2 | 前端 `lodash-es`、`@types/lodash-es`（frontend/package.json 第 81、93 行） | 唯一找到的應用匯入在 frontend/src/components/customer/TagSelector.vue 第 240 行，僅用於第 387–399 行的 500 ms 確認動作。直接改用 frontend/src/utils/debounce.ts 第 27 行的 `debounce` 即可維持尾端觸發。前端鎖檔的 `@types/lodash` 只有這條型別依賴來源，更新後確認也消失。 |
| 3 | 後端 `uuid`（package.json 第 116 行） | 6 個檔案共 13 處只用零參數 `uuidv4()`。改為 [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/) 的 `crypto.randomUUID()`，已有先例 src/db/index.ts 第 150 行。同步調整 11 個 `vi.mock('uuid', …)` 測試檔，例如 tests/unit/handlers/webhook-follow.test.ts 第 78 行。可對專案自有的薄封裝做 mock，避免覆寫整個 crypto。測試 LINE 加好友、對話建立、LIFF 指派、自動回覆、QR code 及資料庫新增。 |

第 2 項若要一併處理取消行為，可改用同檔第 123 行的 `createDebouncedFunction`，並在取消與卸載時呼叫 `cancel()`。這會改變原有行為，需先定義確認後立刻關閉是否應保存。用模擬計時器驗證快速連按只發送一次 `update:modelValue` 和 `change`，另測取消、卸載及外部值更新時的最後選取內容。

第 3 項的呼叫點如下，均在 `src/` 下。

| 檔案 | 行號 |
|---|---|
| services/database.ts | 94、131、413、475 |
| services/liff-qrcode-service.ts | 64 |
| modules/auto-reply/services/auto-reply-engine.ts | 729、795 |
| modules/liff/handlers/liff.ts | 264、430 |
| modules/integrations/services/webhook-conversation-service.ts | 139、354 |
| modules/integrations/handlers/line-follow-handler.ts | 232、473 |

本機 Bun 1.4.3 煙霧測試中，既有 `createDebouncedFunction` 連續送入 1、2，再等待 550 ms，只收到 2。接著送入 3 並取消，等待 550 ms 後沒有新增回呼。另產生 1,000 組原生 UUID，格式皆符合 v4，樣本中無重複。這些只驗證本機函式，尚未驗證 Vue 元件、Worker 或變更後的整合流程。

## 需要先決定是否保留原行為

- 前端 `tsx` 可先試將 frontend/package.json 第 37、42–44 行的四個腳本改為 Bun 直接執行，比對輸出、退出碼與檔案副作用。後端 scripts/test-line-connection.ps1 第 175 行仍引用 tsx，且根鎖檔的 drizzle-kit 也依賴它。移除直接宣告未必能清除間接依賴。
- `vue-draggable-plus` 用於 frontend/src/components/team/MemberListSection.vue 第 290 行與 TeamListSection.vue 第 140 行。若產品接受上下移動按鈕，可共用本機陣列排序函式，測試首尾、鍵盤、權限及儲存失敗回復。保留觸控拖曳時建議沿用套件。
- `jspdf` 與 `html2canvas` 在 frontend/src/services/pdfExportService.ts 第 309–310 行按需載入。若能接受使用者自行從列印對話框存檔，可改列印 CSS 與 `window.print()`。直接下載、指定檔名或固定分頁仍有需求時保留。以長對話、跨頁圖片與繁體中文作驗收。
- `lunr` 在 frontend/src/services/messageIndexService.ts 第 13 行。先用真實規模的匿名語料比較建索引耗時、記憶體、查詢 P95、命中率與排序品質。只有在單純子字串搜尋可滿足產品需求且量測通過時，才考慮本機實作。

## 建議保留與維護

保留密碼雜湊 bcryptjs、HTML 清理 DOMPurify、IP 位址解析 ipaddr.js、結構驗證 Zod、QR 編碼 qrcode。這些功能的相容性及邊界案例需要持續維護。前後端框架、ORM、虛擬清單與測試建置工具也不宜為減少依賴數而重寫。

AWS SDK 兩套件集中在 src/modules/file-management/services/presigned-url-service.ts 第 12–13、146、214 行。可以評估以 R2 binding 讀取物件資訊，但只替換 HEAD 仍需保留預簽 PUT 流程。建議先保留 SDK 與簽名測試，避免自行維護簽名規格。

每批變更後檢查對應鎖檔的新增、刪除及版本漂移，在乾淨環境分別執行 `bun install --frozen-lockfile`、相關 Vitest、兩端 `bun run build` 及根目錄 `bun run check`。減少套件能縮小信任範圍，仍需審查間接依賴與安裝腳本。
