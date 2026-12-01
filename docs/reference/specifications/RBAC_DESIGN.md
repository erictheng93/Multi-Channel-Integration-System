# RBAC Design (Role-Based Access Control)

> v4.0.0 角色權限設計規格  
> **最後更新**: 2026-05-04

---

## 1. 設計原則

本系統採用 **雙層角色（Dual-Role）** 模型：
- **系統角色（System Role）**：定義一個帳號在「全系統」的最高權限上限
- **團隊角色（Team Role）**：定義一個帳號在「特定團隊」內的職責

兩層角色合併判定一個操作是否被允許。系統角色與團隊角色**互不替代**：一個 Admin 不需要團隊角色就能存取所有團隊；一個 Agent 必須透過團隊角色才能存取對話。

> 歷史註：v3 曾使用 3 層系統角色（Admin / Team / Agent）+ 6 種細分角色（Super Admin / Senior Agent / Viewer 等）。v4 簡化為以下方案。

---

## 2. 系統角色（System Role）

```
Admin   — 全權管理員
Agent   — 客服人員
```

| 角色 | 範圍 | 說明 |
|------|------|------|
| `admin` | 全系統 | 可建立 / 修改 / 刪除任何資源；可跨團隊存取所有對話；可管理渠道憑證、系統設定、備份還原 |
| `agent` | 受團隊範圍限制 | 必須透過團隊角色存取對話；不可改系統設定；不可建立渠道 |

**儲存位置**：`agents.role` 欄位（`'admin' | 'agent'`）

---

## 3. 團隊角色（Team Role）

```
Member       — 一般成員
Lead         — 團隊主管
Supervisor   — 督導
```

| 角色 | 範圍 | 主要能力 |
|------|------|----------|
| `member` | 自己被指派的對話 | 處理對話、發送 / 撤回訊息、貼標籤 |
| `lead` | 整個團隊的對話 | + 指派 / 取消指派團隊內成員、轉移對話、看團隊統計 |
| `supervisor` | 整個團隊 + 跨團隊監看 | + 跨團隊查看（不一定能修改）、覆蓋指派 |

**儲存位置**：`agent_teams.role_in_team` 欄位（`'member' | 'lead' | 'supervisor'`）

**重要設計**：同一個 `agent` 可在不同團隊扮演不同角色（A 團隊是 lead、B 團隊是 member），這是設計上的常態而非例外。

---

## 4. JWT Payload 設計

登入時系統會將團隊資料編入 JWT，避免每次請求都查 DB（型別：`src/types/index.ts` 的 `JWTPayload`；團隊欄位由 `src/utils/auth.ts` 自 `agent_teams` 組出）：

```typescript
interface JWTPayload {
  userId: number | string;
  displayName: string;
  email?: string;
  role: 'admin' | 'agent';                     // 系統角色
  primaryTeamId?: number;                      // 主要團隊（UI 預設視角）
  allowedTeamIds: number[];                    // 所有可存取的團隊 ID
  teamRoles: Record<number, 'member' | 'lead' | 'supervisor'>;  // {teamId: roleInTeam}
  jti?: string; iat: number; exp: number;      // jti 供登出後撤銷
}
```

`POST /api/auth/refresh` 會**重新查 DB**，因此團隊歸屬異動可在下次刷新時生效。

---

## 5. 權限矩陣（核心場景）

### 對話權限

對話權限由系統角色決定（`src/services/permission-service.ts`），**不看團隊角色**：

| 操作 | Admin | Agent（任何團隊角色） |
|------|:-----:|:---------------------:|
| 看對話 | 全部 | 指派給自己任一團隊的對話 + 未指派的共用池 |
| 回覆 / 發送訊息 | ✓ | 同上範圍 |
| 指派 / 取消指派 / 轉移對話 | ✓ | – |
| 收回訊息 | ✓ | 限自己發的 |

> **未指派對話（`assignedTeamId` 為 null）對所有 agent 可見**（`src/services/conversation-visibility.ts`）：指派是 admin 專屬動作，所有新進對話一開始都是未指派。另一個團隊的對話，詳情與訊息回 403；沒有任何團隊的 agent 只看得到共用池。對話只能指派給「團隊」（`assignedTeamId`），沒有個人指派。

### 團隊管理權限

團隊角色用在團隊端點（`requireTeamRole` / `TEAM_PERMISSIONS`，`src/utils/auth.ts`），階級 member < lead < supervisor，admin 一律通過：

| 操作 | Admin | Supervisor | Lead | Member |
|------|:-----:|:----------:|:----:|:------:|
| 建立 / 刪除團隊 | ✓ | – | – | – |
| 編輯團隊資訊（`PUT /api/teams/:id`） | ✓ | ✓ | – | – |
| 看團隊成員、QR Code | ✓ | ✓ | ✓ | ✓ |
| 批次加入 / 移出成員 | ✓ | ✓ | ✓ | – |
| 變更成員團隊角色、設定主團隊 | ✓ | ✓ | ✓（僅階級低於自己者） | – |
| 產生 / 重新產生 LIFF QR Code、將客服加入團隊 | ✓ | – | – | – |
| 建立 / 停用 / 刪除客服帳號、重設密碼、變更系統角色 | ✓ | – | – | – |

各端點的實際驗證方式以 `docs/reference/api/ROUTE_TABLE.md` 為準。

### 系統管理權限

| 操作 | Admin | Agent |
|------|:-----:|:-----:|
| 改系統設定（含撤回窗口 `recallWindowSeconds`） | ✓ | – |
| 渠道整合 CRUD | ✓ | – |
| 看 / 還原 / 下載備份 | ✓ | – |
| 看活動日誌（全部 / 統計概覽） | ✓ | – |
| 看活動日誌（自己） | ✓ | ✓ |

---

## 6. Middleware 實作模式

`src/middleware/auth.ts` 匯出 `jwtAuth`、`requireAdmin()`、`requireRole()`、`requireTeamAccess()`、`requireTeamRole(requiredRole, teamIdParam = 'id')`、`requireTeamPermission(operation)`。

- `requireTeamRole`：admin 直接通過；否則讀 JWT 的 `teamRoles[teamId]`，階級不足回 403 `Insufficient team permissions`。
- 對話存取不走 middleware，而由 handler 呼叫 `PermissionService.checkPermission`（`conversation.view` 等）與 `getConversationVisibilityCondition`（列表查詢）。

---

## 7. 邊界案例

| 情境 | 行為 |
|------|------|
| Agent 被踢出唯一所屬團隊 | `allowedTeamIds=[]`，能登入、只看得到未指派的共用池；token refresh 後生效 |
| Admin 被加進某團隊 | 不影響 admin 全域權限；`teamRoles[teamId]` 仍會被填入 |
| 同一 Agent 在 A 是 Lead、在 B 是 Member | 兩個獨立判定，互不影響 |
| 對話 `assignedTeamId` 為 null | 「未指派」共用池，所有 agent 與 admin 可見 |
| Lead 試圖修改其他團隊 | 被 `requireTeamRole` 阻擋，回 403 |

---

## 8. 與舊版（v3）差異速查

| 面向 | v3 | v4 |
|------|----|----|
| 系統角色數量 | 3（Admin / Team / Agent） | 2（Admin / Agent） |
| 細分角色 | 6 種（Super Admin / Senior Agent / Viewer 等） | 移除細分，由團隊角色承擔 |
| 對話指派 | 可指派給「個人」或「團隊」 | 僅可指派給「團隊」 |
| 權限載體 | DB 查詢為主 | JWT 內嵌 + refresh 重查 |
| 多團隊歸屬 | 受限 | 完整支援，每團隊獨立角色 |

---

## 9. 相關檔案

- `src/middleware/auth.ts` — Middleware 實作
- `src/utils/auth.ts` — JWT 簽發 / 驗證、`TEAM_PERMISSIONS`
- `src/services/permission-service.ts` — 高階權限判定
- `src/services/conversation-visibility.ts` — 對話可見範圍
- `src/db/schema.ts` — `agent_teams.roleInTeam` 欄位
- `docs/modules/auth.md` — Auth 模組使用者手冊
