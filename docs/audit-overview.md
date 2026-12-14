# 專案效率與供應鏈評估

2026-12-14，main 版本 `0741901e`，Bun 1.4.3。建議先消除安裝時的未鎖版下載、修正客戶清單漏列，再依量測結果安排效能工作。

## 索引與評估範圍

本機 MCP 專案為 `D-Code-Multi_Channel_Integration_System`。原本 12 月 9 日的索引已由執行中的工作更新。12 月 14 日台北時間 11:29:29 的 full 索引狀態 ready，根目錄與 HEAD 一致，36,830 個節點、100,773 條邊。數量會隨文件變化。根範圍 coverage 已取完，0 個檔案因讀取等失敗而跳過，98 個檔案與 20 個目錄按規則排除。129 個檔案部分解析，含 22 TS、36 SQL、42 Markdown、23 PowerShell、3 CSS、2 Shell、1 JSON。例見 src/modules/auth/index.ts 第 7 行的型別再匯出。更新後 package.json 和 .github/dependabot.yml 仍顯示 metadata_changed，已直接讀取檔案核對。跨模組查無引用時應再比對原文。

遍歷初始 Git 追蹤的 2,585 個檔案，統計 2,542 個不含零位元組的文字候選檔，搭配圖譜搜尋、關鍵路徑人工審閱、鎖檔分析及本機驗證。未逐行人工審核全部程式，未連線量測正式環境。

scripts/check-codebase-memory.sh 預設使用另一台電腦的路徑與專案名。在 Git Bash 將 CODEBASE_MEMORY_BIN 設為本機執行檔、CODEBASE_MEMORY_PROJECT 設為上述名稱後通過 4/5 項。CLI 0.10.8 的 detect_changes 結果是文字 changed_files: 0，腳本只認帶引號的 JSON 鍵。另以 cli --json 確認 isError=false，結果位於 content 的文字內。建議更新腳本同時檢查退出碼與兩種輸出格式。

## 第一批工作

1. 根目錄 package.json 第 12 行及 frontend/package.json 第 13 行的 preinstall 均執行 `bunx only-allow bun`，兩份鎖檔皆無此套件。[bunx](https://bun.sh/docs/pm/bunx) 找不到本機套件時可自動安裝。改用儲存庫內的小型 JS 腳本檢查 npm_config_user_agent，以 Bun 和非 Bun 的模擬輸入驗證。CI 已用 frozen-lockfile，另應將部署、備份和上傳報告的 Actions [固定至完整 commit SHA](https://docs.github.com/en/actions/reference/security/secure-use)，並讓 Dependabot 追蹤 GitHub Actions。
2. [後端評估](audit-backend.md) 優先補第 101 筆可見客戶的回歸測試，再把權限條件移入 SQL。分別記錄媒體等待時間和只有客戶連線時的鬧鐘次數。
3. [前端評估](audit-frontend.md) 先消除對話頁籤切換造成的重掛，再量測延遲載入與計時器合併的收益。
4. [依賴精簡](audit-replacements.md) 分批移除 5 個直接依賴，靜態估計 66 項宣告可降至 61 項。移除後需檢查鎖檔，確認是否仍由其他依賴引入。

## 更新決策

[完整版本表](audit-versions.md) 涵蓋根目錄 27 項、前端 39 項直接宣告。兩份 bun.lock 的 packages 分別有 342、453 筆，包含平台專用與間接項目。在兩個目錄各跑 `bun audit --json` 均回傳空物件及退出碼 0。[Bun audit](https://bun.sh/docs/pm/cli/audit) 比對已知公告，無法排除未通報的惡意發版或鎖檔之外的工具。沒有據此判定必須緊急升級的套件。

|順序|版本與理由|合併前驗收|
|---|---|---|
|先更新執行期修補版|Hono 4.13.24 → 4.13.26，兩個 AWS SDK 3.1187.0 → 3.1189.0 同批，vue-virtual 3.13.58 → 3.13.60|分開測路由與授權、R2 預簽上傳、長對話捲動定位|
|分開測次版|vue-i18n 11.5.0、vue-router 5.7.1|切換語言、登入導向、深連結與上一頁|
|例行開發工具|兩端 @types/node、jsdom、tsx，另含 workers-types、ws、Playwright、ESLint、PostCSS、Prettier|按工具分批更新，檢查兩端建置、格式變更及瀏覽器測試|
|需另案決定|Wrangler 精確固定 4.172.1，可評估 4.173.1。Hono 5.0.2 與前端 TypeScript 7.0.2 跨主版|Wrangler 先核對本機打包與 bindings。Hono 另做路由相容測試。依 .github/dependabot.yml 暫留 TS 6，先驗證 vue-tsc、ESLint 與 check-sql-raw。根目錄已有獨立 TS 7 別名|

共 20 項宣告有較新版本，18 項有範圍內更新，其中 Hono 另有跨主版選項。維持既有每週 Dependabot 流程，新增兩份鎖檔的 CI audit。每次審查間接依賴變化、安裝腳本與 overrides，執行相關測試及 `bun run check`。本次只評估，未安裝候選版本或驗證升級後相容性。
