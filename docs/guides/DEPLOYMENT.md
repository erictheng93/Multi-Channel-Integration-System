# 部署指南 (Deployment)

> 依 2026-12-01 的程式碼與 `package.json` 撰寫。指令以專案根目錄為工作目錄。

## TL;DR

- **只有正式環境**：沒有 staging，`wrangler.toml` 不得加入 `[env.*]`。部署目標永遠是正式環境。
- **只能手動部署**：CI 的 `deploy-production` job 是 `if: false`（`.github/workflows/ci-cd.yml`），push 到 main 只做驗證、測試、建置。
- **Worker**：`MCIS_CONFIRM_PRODUCTION=allow:predeploy,allow:deploy bun run deploy`
- **前端（Pages）**：`bun run deploy:pages`，不要直接執行 `wrangler pages deploy`。
- **D1 遷移**：`MCIS_CONFIRM_PRODUCTION=allow:d1:migrate bun run db:migrate`，接著 `bun run db:doc:schema` 並與遷移放在同一個 commit。
- **部署後**：`bun run health:check:all`。

## 部署前

1. **乾淨的工作樹**：`git status` 必須是空的，且 HEAD 是要上線的 commit。`wrangler deploy` 與前端建置打包的是工作樹，不是 commit；未提交的檔案會一起上線。`scripts/deploy-worker.ts` 會把 `git <sha>` 寫進 Worker 版本訊息，工作樹不乾淨時加上 `-dirty`，可用 `wrangler deployments list` 查看。
2. **確認 Cloudflare 帳號**：執行 `wrangler whoami`，確認登入的是持有本專案 Worker、D1 (`mcis-db`)、R2、KV 的帳號。帳號不對時，D1 指令會回 7404 not found。

## Worker 部署

```bash
MCIS_CONFIRM_PRODUCTION=allow:predeploy,allow:deploy bun run deploy
```

| Script | 內容 |
|--------|------|
| `predeploy` | `bun scripts/guard-production-command.ts predeploy -- bun scripts/check-schema-drift.ts` |
| `deploy` | `bun scripts/guard-production-command.ts deploy -- bun scripts/deploy-worker.ts` |

- **正式環境防護**（`scripts/guard-production-command.ts`）：每個受保護的 script 都要求 `MCIS_CONFIRM_PRODUCTION` 含有 `allow:<target>`，多個值以逗號分隔。`bun run deploy` 會先跑 `predeploy`，所以兩個都要給：`allow:predeploy,allow:deploy`。少了任一個，指令會拒絕執行並以 exit 1 結束。
- **Schema drift 檢查**（`predeploy`）：`scripts/check-schema-drift.ts` 比對 `src/db/schema.ts` 與正式 D1，若 schema 定義了 D1 沒有的欄位就中止部署。這代表遷移必須先套用，再部署依賴新欄位的 Worker。
- **實際部署**：`scripts/deploy-worker.ts` 執行 `wrangler deploy --minify --message "git <sha>[-dirty]"`。額外參數會傳給 wrangler，例如 `--dry-run`。

## 前端部署（Cloudflare Pages）

```bash
bun run deploy:pages
```

根目錄的 `deploy:pages` 執行 `scripts/deploy-pages.ts`：

1. 從 `frontend/.env.production` 讀取 `VITE_BACKEND_URL`（檔案不存在或沒有該值就中止）。
2. 在 `frontend/` 執行 `bun run build`。
3. **檢查**：`frontend/dist/assets/**/*.js` 中必須找得到該 URL，否則中止。
4. `bunx wrangler pages deploy frontend/dist --project-name mcis`。

- **為什麼不能直接 `wrangler pages deploy`**：Vite 在建置時把 `VITE_*` 寫死進 bundle。若建置時沒有讀到 `VITE_BACKEND_URL`，產出的 bundle 一載入就壞掉（Vue 不會掛載，畫面停在「載入中...」），而 `wrangler pages deploy` 不會發現。第 3 步的檢查就是為了擋下這種 bundle。
- **`frontend/.env.production` 是必要的，且被 gitignore**（`frontend/.gitignore`）。以 `frontend/.env.production.example` 為範本建立，值與 Cloudflare Pages 後台一致。Pages 後台的環境變數不會進入建置，因為建置在本機執行。
- `frontend/package.json` 也有一個 `deploy:pages`（`frontend/scripts/deploy-to-pages.ts`），它沒有第 3 步的檢查。請一律在根目錄執行。

## 同時變更 Worker 與前端時的順序

原則：**不要先部署消費端，再部署它依賴的提供端；也不要在消費端還在使用時移除提供端。**

| 變更 | 順序 |
|------|------|
| 前端需要新的端點或新欄位 | 先遷移（如有）→ Worker → 前端 |
| Worker 移除或改名目前線上前端仍在呼叫的端點 | 先部署不再呼叫它的前端 → 再部署 Worker |
| Worker 需要新的 D1 欄位 | 先 `db:migrate` → 再 Worker（`predeploy` 的 drift 檢查會擋下順序錯誤） |
| 移除 D1 欄位 | 先部署不再讀寫該欄位的 Worker → 再遷移 |

## D1 遷移

```bash
MCIS_CONFIRM_PRODUCTION=allow:d1:migrate bun run db:migrate   # wrangler d1 migrations apply DB --remote
bun run db:doc:schema          # 由正式庫重新產生 docs/architecture/SCHEMA.md
bun run db:doc:schema:check    # 確認文件不是舊的（過期時 exit 1）
```

- `docs/architecture/SCHEMA.md` 必須與遷移放在**同一個 commit**。CI 的 `schema-doc` job 在 main 上執行 `db:doc:schema:check`，忘了就會變紅。
- 不要手動編輯 `SCHEMA.md`，下次產生會覆蓋。
- 遷移無法由 Worker 回滾撤銷，見下方「回滾」。遷移前的備份與還原流程見 [`BACKUP_AND_RESTORE.md`](../operations/BACKUP_AND_RESTORE.md)。

## 部署後檢查

| 檢查 | 指令 / 端點 | 說明 |
|------|-------------|------|
| 系統健康 | `bun run health:check`（`GET /api/system/health`） | 公開，含 D1 `SELECT 1` |
| WebSocket 存活 | `bun run health:check:ws`（`GET /api/websocket/health`） | 公開，輕量存活檢查 |
| 兩者一起 | `bun run health:check:all` | 兩個 `curl -f`，任一失敗就非 0 |
| Worker 版本 | `wrangler deployments list` | 確認最新版本訊息是預期的 `git <sha>`，且沒有 `-dirty` |
| 前端 | 開啟正式網址並登入 | 確認不會停在「載入中...」 |
| 即時日誌 | `wrangler tail` | 觀察部署後的錯誤 |

## 回滾

### Worker

```bash
wrangler deployments list                 # 找到上一個正常版本的 version id
wrangler rollback <version-id> -m "原因"  # 切回該版本
```

- 回滾只切換 Worker 程式碼，**不會**撤銷 D1 遷移。若新版本搭配了遷移，回滾前先確認舊版程式碼能在新 schema 下運作；需要還原資料時依 [`BACKUP_AND_RESTORE.md`](../operations/BACKUP_AND_RESTORE.md)。
- 也可以從上一個正常 commit 的乾淨工作樹重新執行 `bun run deploy`。

### 前端

- 從上一個正常 commit 的乾淨工作樹重新執行 `bun run deploy:pages`。
- `wrangler pages deployment list --project-name mcis` 可列出 Pages 的部署紀錄。wrangler 沒有 Pages 回滾指令；要切回舊部署請在 Cloudflare dashboard 的 Pages 專案中操作。

### WebSocket 緊急關閉開關

`POST /api/websocket/migration-config`（`websocketAuth`，只讀 `mcis_access` cookie；handler 限 admin）可把 `enableWebSocket` 設為 `false`：新的 `GET /api/websocket/connect` 回 503，事件廣播停止。關閉時 body 必須帶 `"confirmDisable": true`，否則回 400。重新開啟送 `{"enableWebSocket": true}`。目前設定可用 `GET /api/websocket/migration-status`（需登入）查看。設定存在 KV `SESSIONS` 的 `websocket_migration_config`。

設定 `API_BASE`（API 站點）、`ADMIN_EMAIL` 和 `ADMIN_PASSWORD` 後，可用以下腳本操作。兩者都會登入取得工作階段 cookie，並在寫入後讀回設定。

- `pwsh -File scripts/emergency-rollback.ps1` 預設只查詢狀態。加上 `-RollbackLevel emergency` 並輸入 `YES` 會關閉新的 WebSocket 連線與廣播。現有連線可能持續到中斷。系統沒有實作依百分比分流，`safe` 和 `partial` 會回報錯誤。
- `bash scripts/reset-migration-config.sh` 將五個遷移功能旗標設為關閉，並將記錄的比例設為 0%。它保留目前的 WebSocket 連線開關；這個操作不會將流量切換到 SSE。

## 相關文件

- [`BACKUP_AND_RESTORE.md`](../operations/BACKUP_AND_RESTORE.md) — D1 備份與還原
- [`API_METRICS_SETUP.md`](../operations/API_METRICS_SETUP.md) — API 監控頁需要的 secrets
- [`../claude/ENVIRONMENT_CONFIG.md`](../claude/ENVIRONMENT_CONFIG.md) — 環境變數與執行期設定
- [`../architecture/DURABLE_OBJECTS.md`](../architecture/DURABLE_OBJECTS.md) — Durable Objects 與 WebSocket 路徑
