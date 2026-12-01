# Teams 模組 — 團隊與成員管理

> **位置**: `src/modules/teams/`  
> **角色**: 把客服分組、設角色、邀人入組。

---

## 1. 這個模組是什麼？

把客服組織成「團隊」（teams），每個團隊獨立管理對話、QR Code、成員。一個客服可同時屬於多個團隊，每個團隊裡的角色（member / lead / supervisor）可獨立設定。

## 2. 解決什麼問題？

| 場景 | Teams 模組做什麼 |
|---|---|
| 公司分成「售前」「售後」兩組 | 建兩個 team，各自獨立工作流 |
| 新人入職 | 管理員以 `POST /api/teams/members` 建立帳號，再加入團隊 |
| 業務希望客戶從 LINE QR 自動進「業務組」 | 用 LIFF QR Code 綁定團隊 |
| 管理員要重置某成員密碼 | `POST /api/teams/members/:memberId/reset` 含密碼策略 |
| 部門重組要把人移到新團隊 | `POST /api/teams/agent-teams/:agentId/join` + `DELETE /api/teams/agent-teams/:agentId/leave/:teamId` |

## 3. 主要功能

- **團隊 CRUD**：建立 / 列表 / 編輯 / 軟刪除（無單一團隊 GET，列表即來源）
- **多團隊歸屬**：一人多團隊，以 `isPrimary` 標示主團隊
- **角色獨立**：同一人在 A 組是 lead、B 組是 member 完全 OK
- **批次成員管理**：一次新增、批次移除（≤ 50）
- **成員帳號管理**（admin）：建立 / 編輯 / 角色 / 狀態 / 刪除 / 批次編輯（可 undo）
- **LIFF QR Code**：產生團隊專屬 LIFF QR，客戶掃描後綁定團隊；含掃描統計
- **密碼重置**：含策略（changeable / unchangeable / must_change）

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `TeamManagement.vue` | 主入口（admin） |
| `TeamListSection.vue` / `TeamCard.vue` | 列表 |
| `AddTeamModal.vue` / `EditTeamModal.vue` | 建立 / 編輯 |
| `TeamMemberSection.vue` / `TeamMemberCard.vue` | 成員管理 |
| `MultiTeamSelector.vue` | 用戶切換目前所在團隊 |
| `SelectMemberToTeamModal.vue` | 把 agent 加進團隊 |

## 5. 主要 API 端點

| 方法 | 路徑 | 驗證 |
|---|---|---|
| GET | `/api/teams` | JWT（agent 只拿到主團隊；支援 `search`） |
| POST | `/api/teams` | admin |
| PUT | `/api/teams/:id` | team role supervisor |
| DELETE | `/api/teams/:id` | admin |
| GET | `/api/teams/:id/members` | JWT + 團隊成員 |
| POST | `/api/teams/:id/members/batch` | team role lead |
| POST | `/api/teams/:id/members/bulk-remove` | team role lead（≤ 50） |
| GET / POST | `/api/teams/:id/qr-code/liff` | GET：JWT + 團隊成員；POST：admin |
| GET | `/api/teams/:id/qr-code/liff/stats` | JWT + 團隊成員 |
| GET | `/api/teams/agent-teams/:agentId` | JWT（本人或 admin） |
| GET | `/api/teams/agent-teams/team/:teamId/members` | JWT + 團隊成員 |
| POST | `/api/teams/agent-teams/:agentId/join` `/join-multiple` | admin |
| DELETE | `/api/teams/agent-teams/:agentId/leave/:teamId` | team role lead |
| PUT | `/api/teams/agent-teams/:agentId/role/:teamId` `/primary/:teamId` | team role lead |
| GET / POST | `/api/teams/members` | GET：JWT（handler 限 admin）；POST：admin |
| GET | `/api/teams/members/check-email` | admin |
| PUT / DELETE | `/api/teams/members/:memberId` | admin |
| PUT | `/api/teams/members/:memberId/role` `/status` | admin |
| POST | `/api/teams/members/:memberId/reset` | admin（重置密碼 + 策略） |
| POST | `/api/teams/members/bulk-delete` `/bulk-update` `/batch-edit` `/batch-edit/undo` | admin |

## 6. 涉及的 Durable Objects

**不直接呼叫 DO**。成員異動時 `triggerTeamMemberChangeEvent()`（`src/utils/notification-trigger.ts`）經 websocket 模組的事件廣播通知前端。

## 7. 邊界案例與小細節

- **軟刪除以 join 條件實現**：`agents.deletedAt IS NULL` 在 join 時自動排除
- **isPrimary 邏輯**：`PUT /api/teams/agent-teams/:agentId/primary/:teamId` 切換主團隊；JWT 的 `primaryTeamId` 在 refresh 時更新
- **roleInTeam 完全獨立**：同人不同團不同角色是設計的常態
- **QR Code**：存於 `qr_codes` 表；掃描記錄入 `qr_code_scans` 表

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 成員數對不上 | 確認是否有 `deletedAt IS NULL` 過濾 |
| QR 掃描沒反應 | 看 LIFF 設定（`/api/liff/config`）與 `LINE_BOT_ID` env |

---

**相關模組**：[auth](./auth.md)（角色簽發）、[liff](./liff.md)（QR 綁定）
