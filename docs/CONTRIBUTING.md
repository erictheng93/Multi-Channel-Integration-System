# Documentation Contributing Guide

> 本指南說明如何為本專案文檔做出貢獻。文檔結構於 2026-05 重新整理，舊版分類（api/、enterprise/、components/、features/、implementation/、security/、templates/）已不存在，請以 [INDEX.md](./INDEX.md) 為準。

**最後更新**: 2026-12-01

---

## 目錄結構

實際結構如下（以 [INDEX.md](./INDEX.md) 為單一真相來源）：

```
docs/
├── INDEX.md              # 文檔總索引（請以此為準）
├── PROJECT_OVERVIEW.md   # 專案對外完整描述
├── CURRENT_STATUS.md     # v4.0.0 系統現況快照
├── CONTRIBUTING.md       # 本文件
├── WORKSPACE_BOUNDARIES.md # Bun package 邊界
├── UIUX-Design-System.md # Apple-Native Soft Minimalism 設計系統
├── MASTER_USER_FLOW.html # 一頁式角色流程圖（PROJECT_OVERVIEW.md 的衍生視圖）
├── modules/              # 後端模組使用者手冊（一個 src/modules/ 模組一份）
├── reference/            # API 路由總表（reference/api/ROUTE_TABLE.md）、規格書、編碼標準
├── guides/               # 操作與設置指南
├── operations/           # 維運：備份還原等
├── architecture/         # 系統架構；SCHEMA.md 由正式環境產生，不可手改
├── adr/                  # 架構決策紀錄
├── development/          # 組件、工具、前端開發指引
├── claude/               # Claude Code 開發指引
└── history/              # 歷史審計、實作報告、遷移記錄、廢棄方案
```

> 「曾經出現但已被刪除」的舊類別（如 `enterprise/`、`features/`）若你看到舊文檔仍提及，請忽略。

---

## 文件命名規範

1. **使用英文 + 大寫底線**
   - 正確：`WEBSOCKET_FINAL_ARCHITECTURE.md`、`API_REFERENCE.md`
   - 錯誤：`websocket guide.md`、`websocket-guide.md`、`WebSocket指南.md`
2. **模組手冊例外**：`docs/modules/` 內檔案使用小寫加連字符（與 `src/modules/` 資料夾名一致），例如 `delayed-message.md`、`auto-reply.md`
3. **歷史快照加日期**：放在 `history/` 內的審計、報告檔名末尾帶日期，如 `TECHNICAL_DEBT_AUDIT_2026-04-21.md`

---

## 內容規範

### 不准用 Emoji
專案規範禁止 emoji 出現在所有原始碼與文檔。已有 emoji 的舊檔可用以下工具批次清除：
```bash
python3 scripts/remove-emoji.py --root .
```

### 中英文選擇
- 對內文檔：中文（繁體）為主，與專案其他文件一致
- API 參考、規格書（BRD/FRS/NFR/SRS）：英文或雙語
- 不要在同一份文件內混用簡體與繁體

### Markdown 規則
- 統一 UTF-8 編碼
- 使用標準 GFM 語法
- 程式碼區塊指定語言（` ```typescript ` 而非裸 ` ``` `）
- 標題層級從 H1 起，逐級遞進

### 連結規則
- 內部連結使用相對路徑：`[模組索引](./modules/INDEX.md)`
- **每次新增文檔請更新 [INDEX.md](./INDEX.md)** — 否則文檔會被孤立
- 連到原始碼用 `path:line` 格式：`src/routes/pre-registry-routes.ts:74`（行號會漂移，能只寫檔名就只寫檔名）

---

## 何時用哪個目錄

| 你要寫的東西 | 放在哪 |
|---|---|
| 「某模組怎麼用」使用者手冊 | `modules/<module>.md` |
| API 端點規格、欄位定義 | `reference/api/`（端點是否存在以 `ROUTE_TABLE.md` 為準） |
| BRD / FRS / NFR / SRS | `reference/specifications/` |
| 操作步驟、設置流程 | `guides/` |
| 維運、備份還原 | `operations/` |
| 系統設計、架構決策 | `architecture/` |
| 測試方法 | `claude/TESTING.md` |
| 一次性審計、已完成計畫、遷移紀錄 | `history/` |
| Claude Code 專用開發規範 | `claude/` |

**判斷原則**：問自己「這份文檔半年後還有人會讀嗎？」
- 會 → 放在 reference / guides / architecture / modules
- 不會（一次性） → 放在 history

---

## 新增文檔的標準流程

```bash
# 1. 確認目錄正確
# 2. 用相同類別的既有文檔為範本（不要從外部範本複製過時結構）
# 3. 寫完後務必：
#    a. 更新 docs/INDEX.md 加上連結
#    b. 如果是模組手冊，更新 docs/modules/INDEX.md
#    c. 若改了 migration：跑 bun run db:doc:schema，與 migration 同一個 commit 提交 SCHEMA.md
git add docs/
git commit -m "docs: add <topic> guide"
```

---

## 文檔健康檢查

```bash
# 移除所有 emoji（dry-run 不會修改）
python3 scripts/remove-emoji.py --root . --dry-run

# 文件格式檢查（不帶參數即檢查 docs/ 下全部）
python3 scripts/check-docs.py --all
```

Git hooks 對文檔的行為：

- **pre-commit**（`.husky/pre-commit`）每個 commit 都會跑結構性檢查（import 路徑、路由衝突、`sql.raw`、gitleaks 秘密掃描、breakpoints、`.btn` 系統、page roots），與改了什麼檔無關
- **pre-push**（`.husky/pre-push`）若推送範圍內全是文檔（`docs/**`、`*.md`、`*.txt`、`LICENSE`，且不在 `src/`、`shared/`、`frontend/` 之下）會略過 tsc / vue-tsc / eslint；`FULL_CHECK=1 git push` 強制全跑
- `docs/architecture/SCHEMA.md` 有 CI 檢查（`bun run db:doc:schema:check`），手改會讓 CI 變紅

---

## 提交清單

提交文檔變更前確認：

- [ ] 文件名符合命名規範
- [ ] 沒有 emoji
- [ ] UTF-8 編碼，繁體中文（除規格書類）
- [ ] 放在正確目錄
- [ ] 內部連結指向實際存在的檔案
- [ ] 已更新 [INDEX.md](./INDEX.md)
- [ ] 程式碼範例語法正確、可執行
- [ ] 內容反映現況（特別注意 v4.0.0 是 WebSocket+DO，不是 v3 的 SSE+KV）
- [ ] commit 訊息採 Conventional Commits：`docs: ...`、`docs(<scope>): ...`（與 `git log` 一致）

---

## 文檔常見錯誤

| 錯誤 | 修正 |
|---|---|
| 「使用 SSE 連線」 | 「使用 WebSocket + Durable Objects」（v4 已換） |
| 「3 層系統角色 Admin/Team/Agent」 | 「2 層系統角色 Admin/Agent + 3 層團隊角色 Member/Lead/Supervisor」 |
| `npm run xxx` | `bun run xxx`（本專案 Bun only） |
| 「個人對話指派」 | 「團隊對話指派」（v4 已移除個人指派） |
| 連到 `docs/api/`、`docs/enterprise/` | 改連 `docs/reference/api/`、實際對應位置 |
| 「8 個 / 10 個 Durable Objects」 | 「9 個 Durable Objects 綁定」（`wrangler.toml`；`MetricsCollectorDO` 已移除） |
| 引用 2026-12-01 已刪除的端點（agents、sessions、analytics、realtime、delayed-message 等模組的 HTTP API） | 先查 `docs/reference/api/ROUTE_TABLE.md`，不在表內就是不存在 |
