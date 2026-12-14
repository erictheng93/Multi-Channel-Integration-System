# 後端效率評估

基準為 `0741901e`。以下按處理順序排列。從本機原始碼核對執行路徑，未連線至正式環境量測。數字是程式上限或情境推算。

既有測試基線可用 `bun run vitest run tests/unit/modules/queue/media-processing-queue.test.ts tests/integration/handlers/customer-main.integration.test.ts tests/unit/durable-objects/customer-conversation-do-session-revocation.test.ts tests/unit/durable-objects/customer-conversation-do-hibernation.test.ts` 重跑。直接重跑確認 4 檔 23 項通過，退出碼 0。以下驗收案例為改善後應補驗的情境。

## 1. 先依可見範圍查詢客戶，再分頁

`src/core/route-config.ts:94–96` 掛載的客戶清單使用 `src/utils/database.ts:411–425`，讀取最新 100 筆未刪除客戶的全部欄位，完成轉換後才在 `src/modules/customer/handlers/customer-main.ts:219–240` 過濾。若最新 100 筆都屬於其他團隊，客服就會收到空清單，即使第 101 筆屬於其團隊。

把同檔第 19–27 行的可見規則放進 SQL，保留軟刪除條件。管理員不限團隊，其他人可見來源團隊為 NULL 或獲准的客戶。空團隊清單只能看到共用客戶。用建立時間與 ID 同向降冪作游標，保留 count 為當頁筆數。先用本機代表性資料比較 EXPLAIN QUERY PLAN、讀取列數與延遲，再決定是否加索引。SQL 提前過濾可能需要掃過更多列。

驗收包含上述 101 筆案例、相同建立時間跨頁、無團隊、管理員與軟刪除資料。同步核對前端是否會載入下一頁。

## 2. 隔離慢速媒體工作，降低即時訊息等待

`src/runtime/worker-handlers.ts:32` 交給 `src/modules/queue/handlers/line-message-queue.ts:49–87, 96–111` 的批次逐筆 await。LINE 事件、蝦皮推播、媒體與外送訊息共用佇列。`wrangler.toml:112–119` 設每批最多 10 筆，若首筆媒體耗時 2 秒，同批後續最多 9 筆會多等至少 2 秒。縮短收批時間無法消除此等待。

先記錄各類型的入列到開始處理時間、工作耗時、重試率和 p95。若媒體阻塞明顯，優先拆出媒體佇列與死信處理，沿用既有訊息 ID 做冪等更新。驗證父訊息建立早於媒體更新、媒體失敗只重試該筆、同對話訊息順序不變。避免整批無限制並行。

## 3. 讓 Durable Object 依實際待辦排程

`src/durable-objects/CustomerConversationDO.ts:503–516, 536–545, 590–612` 只為 agent/admin 執行存取複查，卻在任一連線存在時排入五分鐘期限。若僅剩 customer 連線且持續一小時，正常情況約有 12 次無需執行該檢查的喚醒。需先確認實際有多少這種連線。

排程時分別求所有連線的最早 token 到期時間、仍需複查的角色期限。最後一名須複查的人離線時，清掉複查期限與重試狀態，保留到期鬧鐘。最後一條連線關閉或出錯時清除鬧鐘，第 498–501 行錯誤路徑也要重算。第 569–576 行目前在達上限後仍以五分鐘週期檢查，應分開追蹤一般複查與失敗重試，確認失敗上限後的連線處理策略。

驗收空閒與清空皆無鬧鐘、僅 customer 時只排到期時間、混合角色取最近期限、休眠恢復保留期限、持續失敗到上限即停止重試。量測每千連線小時的喚醒與儲存寫入次數。
