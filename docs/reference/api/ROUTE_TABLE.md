# HTTP 路由總表 (Route Table)

Snapshot date: 2026-12-01

**產生自 (Generated from)**: branch `chore/remove-dead-endpoints`，commit `b8f4fbf3`
**資料來源**: 執行期 Hono 路由表傾印（見文末「如何重新產生」）+ 2026-11-01..2026-12-01 正式環境 edge 請求統計

> 本文件以執行期路由表為準，逐行對應。不要以 `docs/` 下其他舊 API 文件補充本表，其中許多端點已於 2026-12-01 刪除。

---

## 1. 總覽與計數

| 項目 | 數量 |
|------|------|
| 路由表行數（`METHOD /path`，不含 `ALL …*` 前綴中介層） | 176 |
| 實際 API 端點 | 157 |
| 精確路徑 `ALL` 中介層（`.use()`，非端點） | 9 |
| 萬用字元中介層（`.on([...], '/*', requireAdmin())`） | 6 |
| `OPTIONS` CORS 預檢 | 3 |
| 非 API 頁面（`GET /`） | 1 |
| 實際 API 端點中 30 天內零請求者 | 81 |

157 = 176 − 9 − 6 − 3 − 1。

### 1.1 路由表與 API 介面的差異

路由表（Hono `app.routes`）收錄每一次註冊，不只是端點。本表把以下幾類與端點分開列出：

- **`ALL <精確路徑>` 中介層**：`app.use('/exact/path', ...)` 在路由表中以 `ALL` 方法出現，但只做驗證或檢查後呼叫 `next()`，本身不回應請求。例：`ALL /api/channels`（`jwtAuth`）、`ALL /api/websocket/metrics`（`jwtAuth` + `requireAdmin()`）。
- **`ALL` 端點（例外）**：`ALL /api/customer-conversations/:id/messages`（`router.all`，同時處理 GET 與 POST）與 `ALL /api/webhooks/facebook`（`app.all`，GET 訂閱驗證 + POST 事件）是真正的端點，列在端點表中。
- **萬用字元中介層**：`DELETE|POST|PUT /api/auto-reply/rules/*` 與 `DELETE|POST|PUT /api/auto-reply/schedules/*` 是 `requireAdmin()` 的方法限定掛載，不是端點。
- **`OPTIONS` CORS 預檢**：`src/modules/file-management/handlers/file-proxy.ts` 註冊了 3 個 `OPTIONS` 路由。全域 CORS 中介層（`src/index.ts:47`）先於它們執行，且對所有 `OPTIONS` 請求直接回應，因此這 3 個 handler 實際上不會被執行。
- **非 API 頁面**：`GET /` 回傳服務問候 JSON。
- **`ALL …*` 前綴中介層不在 176 行內**：傾印腳本略過路徑以 `*` 結尾的 `ALL` 行（全域 `app.use('*', ...)` 以及 `xxx.use('/*', jwtAuth)` 這類前綴驗證）。這些中介層的效果已反映在各端點的「驗證」欄。

### 1.2 不在本表中的執行路徑（無法從外部以 HTTP 呼叫）

- **Durable Object 內部 fetch 路由**：各 DO（`ConversationRoom`、`CustomerMessageDO` 等）在 `fetch()` 內自行分派路徑，只能經由 Worker 內的 stub 呼叫。例：`ALL /api/customer-conversations/:id/messages` 與 `GET /api/customer-ws` 會轉發至 DO，但 DO 內的路徑不屬於 Worker 路由表。
- **Queue consumer**：Cloudflare Queues 的 `queue()` 處理器。
- **Cron**：`scheduled()` 處理器。

### 1.3 欄位說明

- **驗證**：依實際中介層鏈與 handler 內檢查判定（以執行期 `router.match()` 取得每條路由實際執行的中介層順序）。
  - `公開`：無身分驗證。
  - `JWT`：`jwtAuth`（或等效：`websocketAuth`、`checkReportsAccess`、handler 內 `verifyConversationAccess`）。
  - `admin`：`requireAdmin()` / `requireManagerOrAdmin()` / `requireRole('admin')`（三者在目前的二層角色制下都只放行 admin），或 handler 內 `role !== 'admin'` 即拒絕。
  - `team role <角色>`：`requireTeamRole()`，admin 略過；`團隊成員`：`requireTeamAccess()`，admin 略過。
- **呼叫者**：`shared/api-contracts` 中的 contract 名稱（括號內為使用它的前端檔案），或直接呼叫的前端檔案、外部平台、腳本/CI。找不到時寫 `none found`。「wrapper 無引用」表示 contract 與 `frontend/src/api/*` 包裝函式存在，但前端沒有任何地方呼叫該包裝函式。
- **30 天請求數**：`edge_routes.tsv` 的總請求數（2026-11-01..2026-12-01），不在該檔中者為 0。
- **Handler**：路由註冊所在的 `檔案:行號`（以執行期堆疊取得，並與原始碼核對）。

另外，`/api/teams/members/*`、`/api/teams/agent-teams/*`、`/api/teams/:id/members*`、`/api/teams/:id/qr-code/*` 與 `POST /api/auth/change-password` 在驗證之前還會經過 `blockSystemAgentTarget()`，拒絕以內建 system 帳號為對象的變更請求；`GET|POST /api/teams` 與 `PUT|DELETE /api/teams/:id` 不受其影響（該中介層註冊順序在這些路由之後）。

---

## 2. 驗證 (auth)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| POST | `/api/auth/login` | 公開（`loginRateLimiter` + `loginAccountCeiling` 限流） | 帳密登入，建立工作階段並設定 auth cookie | `authContracts.login`（frontend/src/api/auth.ts）；scripts/admin/login-and-test.ts | 181 | src/modules/auth/handlers/auth-main.ts:249 |
| POST | `/api/auth/logout` | JWT（`jwtAuth` 只讀 HttpOnly cookie，並對 POST 檢查 CSRF） | 登出：刪除工作階段並撤銷 access token | `authContracts.logout`（frontend/src/api/auth.ts） | 2 | src/modules/auth/handlers/auth-main.ts:458 |
| POST | `/api/auth/refresh` | 公開（需 refresh cookie；`authRateLimiter` 限流） | 以 refresh cookie 換發 access token | frontend/src/api/base.ts | 440 | src/modules/auth/handlers/auth-main.ts:758 |
| GET | `/api/auth/me` | JWT | 目前使用者資料與所屬團隊（讀 `agent_teams`） | `authContracts.me`（frontend/src/api/auth.ts） | 1352 | src/modules/auth/handlers/auth-main.ts:574 |
| PUT | `/api/auth/me` | JWT | 客服自助修改個人資料（白名單：僅 `displayName`） | frontend/src/views/ProfileView.vue | 0 | src/modules/auth/handlers/auth-main.ts:623 |
| POST | `/api/auth/change-password` | JWT，或一次性 `temp_password_change` token | 修改自己的密碼（含強制改密碼流程） | `authContracts.changePassword`（frontend/src/api/auth.ts；ForcedPasswordChange.vue、ProfileView.vue） | 0 | src/modules/teams/handlers/password.ts:158 |

## 3. 團隊與成員 (teams & members)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/teams` | JWT | 團隊列表（agent 只回主團隊） | `teamContracts.getTeams`（frontend/src/api/team.ts） | 3464 | src/modules/teams/handlers/team-crud.ts:211 |
| POST | `/api/teams` | admin | 建立團隊 | `teamContracts.createTeam`（frontend/src/api/team.ts） | 1 | src/modules/teams/handlers/team-crud.ts:260 |
| PUT | `/api/teams/:id` | team role supervisor | 更新團隊 | `teamContracts.updateTeam`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/team-crud.ts:100 |
| DELETE | `/api/teams/:id` | admin | 刪除團隊（軟刪除：設定 `deleted_at`，並寫入可還原的活動紀錄） | `teamContracts.deleteTeam`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/team-crud.ts:152 |
| GET | `/api/teams/:id/members` | JWT + 團隊成員 | 指定團隊的成員 | `teamContracts.getTeamMembersByTeam`、`teamContracts.getTeamMembers`（frontend/src/api/team.ts） | 124 | src/modules/teams/handlers/team-members.ts:198 |
| POST | `/api/teams/:id/members/batch` | team role lead | 批次加入成員（已在團隊者略過） | `teamContracts.batchAddMembersToTeam`（frontend/src/api/team.ts） | 1 | src/modules/teams/handlers/team-members.ts:81 |
| POST | `/api/teams/:id/members/bulk-remove` | team role lead | 批次移出成員 | `teamContracts.bulkRemoveMembersFromTeam`（frontend/src/api/team.ts；TeamMemberSection.vue） | 0 | src/modules/teams/handlers/team-members.ts:38 |
| GET | `/api/teams/:id/qr-code/liff` | JWT + 團隊成員 | 取得團隊 LIFF QR Code | `teamContracts.getLiffQRCode`（frontend/src/api/team.ts） | 2 | src/modules/teams/handlers/team-qr.ts:123 |
| POST | `/api/teams/:id/qr-code/liff` | admin | 產生或重新產生團隊 LIFF QR Code | `teamContracts.generateLiffQR`（frontend/src/api/team.ts；stores/qrcode.ts） | 0 | src/modules/teams/handlers/team-qr.ts:159 |
| GET | `/api/teams/:id/qr-code/liff/stats` | JWT + 團隊成員 | LIFF QR Code 統計 | `teamContracts.getLiffQRStats`（frontend/src/api/team.ts） | 2 | src/modules/teams/handlers/team-qr.ts:79 |
| GET | `/api/teams/agent-teams/:agentId` | JWT（handler：本人或 admin） | 客服所屬的所有團隊 | `teamMembershipContracts.getAgentTeams`（frontend/src/api/team.ts；useMemberTeams.ts） | 0 | src/modules/teams/handlers/agent-teams.ts:60 |
| GET | `/api/teams/agent-teams/team/:teamId/members` | JWT + 團隊成員 | 團隊成員及其多團隊資訊 | `teamMembershipContracts.getTeamMembersWithTeams`（frontend/src/api/team.ts） | 2 | src/modules/teams/handlers/agent-teams.ts:40 |
| POST | `/api/teams/agent-teams/:agentId/join` | admin | 將客服加入一個團隊 | `teamMembershipContracts.joinTeam`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/agent-teams.ts:90 |
| POST | `/api/teams/agent-teams/:agentId/join-multiple` | admin | 將客服一次加入多個團隊 | `teamMembershipContracts.joinMultipleTeams`（frontend/src/api/team.ts；useMemberEditForm.ts） | 0 | src/modules/teams/handlers/agent-teams.ts:202 |
| DELETE | `/api/teams/agent-teams/:agentId/leave/:teamId` | team role lead（handler 另做階級檢查，可對自己） | 將客服移出團隊 | `teamMembershipContracts.leaveTeam`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/agent-teams.ts:317 |
| PUT | `/api/teams/agent-teams/:agentId/role/:teamId` | team role lead（handler：只能改階級低於自己的成員） | 變更成員在團隊中的角色與主團隊旗標 | `teamMembershipContracts.updateAgentTeamRole`（frontend/src/api/team.ts；wrapper 無引用） | 0 | src/modules/teams/handlers/agent-teams.ts:426 |
| PUT | `/api/teams/agent-teams/:agentId/primary/:teamId` | team role lead（handler 另做階級檢查） | 設定客服的主團隊 | `teamMembershipContracts.setPrimaryTeam`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/agent-teams.ts:489 |
| GET | `/api/teams/members` | JWT（handler 限 admin） | 所有客服成員列表（含多團隊資訊） | `teamContracts.getMembers`（frontend/src/api/team.ts） | 383 | src/modules/teams/handlers/members.ts:99 |
| POST | `/api/teams/members` | admin | 建立客服帳號 | `teamContracts.addMember`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/members.ts:200 |
| GET | `/api/teams/members/check-email` | admin | 檢查 email 是否已被使用 | `teamContracts.checkEmail`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/members.ts:172 |
| PUT | `/api/teams/members/:memberId` | admin | 更新成員資料 | `teamContracts.updateMember`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/members.ts:393 |
| DELETE | `/api/teams/members/:memberId` | admin | 刪除客服帳號（不可刪除自己） | `teamContracts.removeMember`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/members.ts:447 |
| PUT | `/api/teams/members/:memberId/role` | admin | 變更成員的系統角色 | `teamContracts.updateMemberRole`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/members.ts:326 |
| PUT | `/api/teams/members/:memberId/status` | admin | 啟用或停用成員（`isActive`） | `teamContracts.updateMemberStatus`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/members.ts:259 |
| POST | `/api/teams/members/:memberId/reset` | admin | 重設成員密碼並設定密碼政策 | `teamContracts.resetPasswordWithPolicy`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/password.ts:84 |
| POST | `/api/teams/members/bulk-delete` | admin | 批次刪除成員 | `teamContracts.bulkDeleteMembers`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/members.ts:514 |
| POST | `/api/teams/members/bulk-update` | admin | 批次更新成員（上限 50） | `teamContracts.bulkUpdateMembers`（frontend/src/api/team.ts） | 0 | src/modules/teams/handlers/members.ts:598 |
| POST | `/api/teams/members/batch-edit` | admin | 批次編輯成員，回傳 undo token | `teamContracts.batchEditMembers`（frontend/src/api/team.ts；useBulkMemberEdit.ts） | 0 | src/modules/teams/handlers/members.ts:692 |
| POST | `/api/teams/members/batch-edit/undo` | admin | 以 undo token 撤銷批次編輯 | `teamContracts.undoBatchEdit`（frontend/src/api/team.ts；TeamManagement.vue） | 0 | src/modules/teams/handlers/members.ts:821 |

## 4. 對話 (conversations)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/conversations` | JWT（依對話可見範圍） | 可見對話列表（標籤、搜尋、分頁篩選） | `conversationContracts.list`、`conversationContracts.listPaginated`（frontend/src/api/conversations.ts） | 13837 | src/modules/conversations/handlers/conversation-queries.ts:508 |
| GET | `/api/conversations/stats` | JWT（依對話可見範圍） | 可見對話統計（狀態與各團隊分佈） | `conversationContracts.stats`（frontend/src/api/conversations.ts） | 13977 | src/modules/conversations/handlers/conversation-queries.ts:224 |
| GET | `/api/conversations/waiting` | JWT（依對話可見範圍） | 等待回覆的對話（KV 快取） | `conversationContracts.waiting`（frontend/src/api/conversations.ts） | 4180 | src/modules/conversations/handlers/conversation-queries.ts:280 |
| GET | `/api/conversations/:id` | JWT + PermissionService `conversation.view` | 對話詳情 | `conversationContracts.get`（frontend/src/api/conversations.ts） | 2420 | src/modules/conversations/handlers/conversation-queries.ts:310 |
| POST | `/api/conversations/:id/assign` | JWT + PermissionService `conversation.assign`（agent 角色無此權限，實際僅 admin） | 指派對話到團隊 | `conversationContracts.assign`（frontend/src/api/conversations.ts） | 41 | src/modules/conversations/handlers/conversation-assignment.ts:46 |
| POST | `/api/conversations/:id/unassign` | JWT + PermissionService `conversation.assign`（實際僅 admin） | 取消對話指派 | `conversationContracts.unassign`（frontend/src/api/conversations.ts；stores/conversations） | 0 | src/modules/conversations/handlers/conversation-assignment.ts:258 |
| POST | `/api/conversations/:id/transfer` | JWT（admin 直接通過；其他角色需 `conversation.assign`，實際僅 admin） | 在團隊之間轉移對話 | `conversationContracts.transfer`（frontend/src/api/conversations.ts） | 1 | src/modules/conversations/handlers/conversation-assignment.ts:452 |
| POST | `/api/conversations/:id/close` | JWT（限可見對話，否則 404） | 結案 | `conversationContracts.close`（frontend/src/api/conversations.ts） | 24 | src/modules/conversations/handlers/conversation-assignment.ts:694 |
| POST | `/api/conversations/:id/reopen` | JWT（限可見對話，否則 404） | 重新開啟對話 | `conversationContracts.reopen`（frontend/src/api/conversations.ts） | 8 | src/modules/conversations/handlers/conversation-assignment.ts:695 |
| PUT | `/api/conversations/:id/read` | JWT + `conversation.view` | 本人標記對話已讀並清除本人的手動未讀 | `conversationContracts.markAsRead`（frontend/src/api/conversations.ts） | 426 | src/modules/conversations/handlers/conversation-read.ts:20 |
| PUT | `/api/conversations/:id/unread` | JWT + `conversation.view` | 本人手動標記對話未讀 | `conversationContracts.markAsUnread`（frontend/src/api/conversations.ts） | 10 | src/modules/conversations/handlers/conversation-read.ts:70 |
| POST | `/api/conversations/bulk` | JWT（限可見對話；`assign` 操作需 `conversation.assign`） | 批次操作（assign、close、reopen、set_priority、add_tags、remove_tags） | `conversationContracts.bulk`（frontend/src/api/conversations.ts；stores/conversations.ts 的 bulkClose/bulkReopen） | 0 | src/modules/conversations/handlers/conversation-bulk.ts:48 |
| POST | `/api/conversations/:id/attachments` | JWT（handler 檢查團隊範圍） | 送出訊息前上傳附件到 R2 | `conversationMessageContracts.uploadAttachment`（frontend/src/api/message.ts）；useFileUploadProgress.ts | 39 | src/modules/conversations/handlers/conversation-messages.ts:182 |

以下 8 條是 `/api/conversations/:id/messages*` 舊路徑家族，與 `ALL /api/customer-conversations/:id/messages` 功能重疊（見第 18 節）。

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/conversations/:id/messages` | JWT + `conversation.view` | 對話訊息列表（支援分頁） | `conversationMessageContracts.list`、`conversationMessageContracts.listPaginated`（frontend/src/api/message.ts；stores/conversations.ts、stores/conversations/cacheStrategy.ts）；`conversationContracts.messages`（frontend/src/api/conversations.ts） | 2 | src/modules/conversations/handlers/conversation-messages.ts:1080 |
| POST | `/api/conversations/:id/messages` | JWT + PermissionService `message.send` | 發送訊息（寄件者一律為目前使用者） | `conversationMessageContracts.send`（frontend/src/api/message.ts；stores/conversations.ts）；`conversationContracts.sendMessage`（frontend/src/api/conversations.ts） | 2 | src/modules/conversations/handlers/conversation-messages.ts:318 |
| GET | `/api/conversations/:id/messages/search` | JWT + `conversation.view` | 對話內訊息搜尋 | `conversationMessageContracts.search`（frontend/src/api/message.ts；MessageSearch.vue） | 0 | src/modules/conversations/handlers/conversation-messages.ts:653 |
| GET | `/api/conversations/:id/messages/:messageId` | JWT + `conversation.view` | 讀取單一訊息 | `conversationMessageContracts.get`（frontend/src/api/message.ts；wrapper 無引用） | 0 | src/modules/conversations/handlers/conversation-messages.ts:740 |
| PUT | `/api/conversations/:id/messages/:messageId` | JWT（handler：寄件者或 admin） | 編輯訊息內容（已收回者不可編輯） | `conversationMessageContracts.edit`（frontend/src/api/message.ts；wrapper 無引用） | 0 | src/modules/conversations/handlers/conversation-messages.ts:805 |
| DELETE | `/api/conversations/:id/messages/:messageId` | JWT（handler：寄件者或 admin） | 收回訊息 | `conversationMessageContracts.recall`（frontend/src/api/message.ts；useConversationActions.ts） | 10 | src/modules/conversations/handlers/conversation-messages.ts:917 |
| PUT | `/api/conversations/:id/messages/read` | JWT + `conversation.view` | 將對話全部訊息標記已讀 | `conversationMessageContracts.markAllAsRead`（frontend/src/api/message.ts；wrapper 無引用） | 0 | src/modules/conversations/handlers/conversation-messages.ts:521 |
| PUT | `/api/conversations/:id/messages/:messageId/read` | JWT + `conversation.view` | 將單一訊息標記已讀 | `conversationMessageContracts.markMessageAsRead`（frontend/src/api/message.ts；wrapper 無引用） | 0 | src/modules/conversations/handlers/conversation-messages.ts:607 |

## 5. 客戶對話 (customer-conversations)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| ALL | `/api/customer-conversations/:id/messages` | JWT（handler 內以 header 或 cookie token 驗證；cookie 時需 CSRF）+ 對話可見範圍 | GET 讀取、POST 送出客戶對話訊息，轉發至 `CustomerMessageDO` | frontend/src/composables/useCustomerMessages.ts、composables/message-input/useMessageSending.ts、components/conversation/ConversationCard.vue | 4047（GET 3644 + POST 403） | src/modules/customer-conversations/handlers/customer-messages.ts:100 |
| GET | `/api/customer-conversations/:id/reply-window` | JWT（handler 內驗證）+ 對話可見範圍 | 查詢目前回覆是否仍可使用免費 LINE Reply API 及到期時間 | frontend/src/composables/useReplyWindow.ts | 7077 | src/modules/customer-conversations/handlers/customer-messages.ts:62 |
| GET | `/api/customer-ws` | JWT（query `sessionId` 或 cookie）+ Origin 檢查 + 對話可見範圍 | 客戶對話 WebSocket 升級，轉發至 DO | frontend/src/services/customerWebSocketManager.ts | 4533 | src/modules/customer-conversations/handlers/customer-ws.ts:30 |

## 6. 客戶 (customers)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/customers` | JWT（結果依團隊範圍過濾） | 客戶列表 | `exportContracts.customers`（frontend/src/api/export.ts） | 513 | src/modules/customer/handlers/customer-main.ts:219 |
| GET | `/api/customers/:customerId` | JWT（不可見的客戶回 404） | 客戶詳情與其對話 | none found | 0 | src/modules/customer/handlers/customer-main.ts:97 |
| PATCH | `/api/customers/:customerId` | JWT（handler `canEditCustomerName`） | 設定客服自訂的客戶暱稱 `customName` | frontend/src/api/customers.ts（CustomerNameEditor.vue） | 95 | src/modules/customer/handlers/customer-main.ts:141 |
| GET | `/api/customers/:customerId/tags` | JWT + 客戶團隊範圍 | 客戶的標籤 | `tagContracts.getCustomerTags`（frontend/src/api/tags.ts） | 3221 | src/modules/customer/handlers/customer-main.ts:93 |
| PUT | `/api/customers/:customerId/tags` | JWT + 客戶團隊範圍 | 以新清單取代客戶的全部標籤 | `tagContracts.setCustomerTags`（frontend/src/api/tags.ts；ConversationHeader.vue） | 0 | src/modules/customer/handlers/customer-main.ts:254 |
| GET | `/api/customers/tags/available` | JWT | 可用標籤清單（標籤選擇器） | `tagContracts.list`（frontend/src/api/tags.ts） | 2204 | src/modules/customer/handlers/customer-main.ts:84 |

中介層（非端點）：

| 方法 | 路徑 | 類型 | 作用 | 註冊位置 |
|------|------|------|------|----------|
| ALL | `/api/customers/:customerId/tags` | `.use()` 中介層 | `requireIntId('customerId')` + 團隊範圍檢查，不可見的客戶回 404 | src/modules/customer/handlers/customer-main.ts:68 |

## 7. 標籤 (tags)

所有路由經 `tagMainHandler.use('/*', jwtAuth)`（src/modules/tags/handlers/tag-main.ts:15）。handler 內沒有角色檢查；列表類結果依團隊範圍過濾。

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| POST | `/api/tags` | JWT | 建立標籤 | `tagContracts.create`（frontend/src/api/tags.ts） | 10 | src/modules/tags/handlers/tag-main.ts:41 |
| PUT | `/api/tags/:id` | JWT | 更新標籤 | `tagContracts.update`（frontend/src/api/tags.ts；useTagActions.ts） | 0 | src/modules/tags/handlers/tag-main.ts:34 |
| DELETE | `/api/tags/:id` | JWT | 軟刪除標籤 | `tagContracts.delete`（frontend/src/api/tags.ts；useTagActions.ts） | 0 | src/modules/tags/handlers/tag-main.ts:37 |
| GET | `/api/tags/:id/stats` | JWT | 標籤使用統計 | `tagContracts.getUsageStats`（frontend/src/api/tags.ts；TagStatsModal.vue） | 0 | src/modules/tags/handlers/tag-main.ts:24 |
| GET | `/api/tags/:id/customers` | JWT（依客戶團隊範圍） | 帶有此標籤的客戶 | `tagContracts.getCustomers`（frontend/src/api/tags.ts；TagStatsModal.vue） | 0 | src/modules/tags/handlers/tag-main.ts:27 |
| GET | `/api/tags/:id/conversations` | JWT（依對話可見範圍） | 帶有此標籤的對話 | `tagContracts.getConversations`（frontend/src/api/tags.ts） | 27 | src/modules/tags/handlers/tag-main.ts:30 |

## 8. 訊息匯出 (messages export)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/messages/export/agents` | JWT | 匯出篩選用的客服列表 | `exportContracts.agents`（frontend/src/api/export.ts） | 587 | src/modules/messaging/handlers/messaging/routes/export.ts:41 |
| GET | `/api/messages/export/count` | JWT（依對話可見範圍） | 符合篩選條件的訊息數，供匯出前確認 | `exportContracts.count`（frontend/src/api/export.ts） | 1016 | src/modules/messaging/handlers/messaging/routes/export.ts:76 |
| GET | `/api/messages/export` | JWT（依對話可見範圍） | 匯出訊息（JSON / CSV / TXT） | frontend/src/api/export.ts | 0 | src/modules/messaging/handlers/messaging/routes/export.ts:142 |

## 9. 檔案 (files)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| POST | `/api/files/upload` | JWT | 上傳檔案 | `fileContracts.uploadFile`（frontend/src/api/files.ts）；components/file/FileUploader.vue、composables/file-upload/uploadTransport.ts | 0 | src/modules/file-management/handlers/file-main.ts:101 |
| DELETE | `/api/files/:fileId` | JWT（handler `canDeleteFile`） | 刪除檔案 | `fileContracts.delete`（frontend/src/api/files.ts）；FileUploader.vue、uploadTransport.ts | 0 | src/modules/file-management/handlers/file-main.ts:112 |
| GET | `/api/files/public/*` | 公開（需有效 HMAC 簽章 `sig`/`exp`） | 以 R2 key 代理下載檔案 | frontend/src/composables/team-management/useQRCodeDownloader.ts | 165 | src/modules/file-management/handlers/file-proxy.ts:31 |
| GET | `/api/files/download/:attachmentId` | 公開（需有效 HMAC 簽章，簽章綁定 R2 key） | 以附件 ID 代理下載檔案 | frontend/src/composables/message/useMessageAttachment.ts | 26 | src/modules/file-management/handlers/file-proxy.ts:98 |
| GET | `/api/files/line-proxy/:lineMessageId` | JWT | 代理 LINE 訊息內容（先查 R2 是否已存） | frontend/src/composables/message/useMessageAttachment.ts | 0 | src/modules/file-management/handlers/file-proxy.ts:187 |

CORS 預檢（非端點）：全域 CORS 中介層 src/index.ts:47 先攔截所有 `OPTIONS` 請求並回應，以下 3 個 handler 不會被執行。

| 方法 | 路徑 | 作用 | 30 天請求數 | Handler |
|------|------|------|------------:|---------|
| OPTIONS | `/api/files/public/*` | 回 204 與 `Access-Control-Allow-Origin: *` | 0 | src/modules/file-management/handlers/file-proxy.ts:345 |
| OPTIONS | `/api/files/download/:attachmentId` | 回 204 與 `Access-Control-Allow-Origin: *` | 0 | src/modules/file-management/handlers/file-proxy.ts:357 |
| OPTIONS | `/api/files/line-proxy/:lineMessageId` | 回 `createCorsPreflightResponse()` | 0 | src/modules/file-management/handlers/file-proxy.ts:338 |

## 10. 通知 (notifications)

所有通知查詢與異動都以 JWT 中的 `userId` 為範圍。

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/notifications` | JWT | 目前使用者的通知列表（類型、優先度、已讀篩選） | `notificationContracts.list`（frontend/src/api/notifications.ts） | 673 | src/modules/notifications/handlers/notification-router.ts:75 |
| GET | `/api/notifications/recent` | JWT | 最近的通知 | `notificationContracts.recent`（frontend/src/api/notifications.ts） | 36016 | src/modules/notifications/handlers/notification-router.ts:34 |
| GET | `/api/notifications/unread-count` | JWT | 未讀數 | `notificationContracts.unreadCount`（frontend/src/api/notifications.ts） | 35965 | src/modules/notifications/handlers/notification-router.ts:28 |
| GET | `/api/notifications/stats` | JWT | 通知統計（依類型與優先度） | `notificationContracts.stats`（frontend/src/api/notifications.ts） | 833 | src/modules/notifications/handlers/notification-router.ts:22 |
| GET | `/api/notifications/settings` | JWT | 讀取通知設定 | `notificationContracts.settings`（frontend/src/api/notifications.ts） | 918 | src/modules/notifications/handlers/notification-router.ts:46 |
| PUT | `/api/notifications/settings` | JWT | 更新通知設定 | `notificationContracts.updateSettings`（frontend/src/api/notifications.ts） | 0 | src/modules/notifications/handlers/notification-router.ts:51 |
| PUT | `/api/notifications/:id/read` | JWT | 標記單則通知已讀 | `notificationContracts.markAsRead`（frontend/src/api/notifications.ts） | 41 | src/modules/notifications/handlers/notification-router.ts:59 |
| PUT | `/api/notifications/mark-all-read` | JWT | 全部標記已讀 | `notificationContracts.markAllAsRead`（frontend/src/api/notifications.ts） | 22 | src/modules/notifications/handlers/notification-router.ts:40 |
| DELETE | `/api/notifications/:id` | JWT | 刪除通知 | `notificationContracts.delete`（frontend/src/api/notifications.ts；stores/notifications.ts） | 0 | src/modules/notifications/handlers/notification-router.ts:67 |

## 11. 活動紀錄 (activities)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/activities` | JWT（非 admin 只看自己的紀錄） | 活動紀錄列表 | `activityContracts.list`（frontend/src/api/activities.ts） | 2983 | src/modules/activities/handlers/activity.ts:25 |
| GET | `/api/activities/overview` | JWT（handler 限 admin） | 活動統計概覽 | `activityContracts.getOverview`（frontend/src/api/activities.ts） | 24 | src/modules/activities/handlers/activity.ts:17 |
| GET | `/api/activities/export` | JWT（非 admin 只匯出自己的紀錄） | 匯出活動紀錄 CSV | frontend/src/api/activities.ts（`activitiesApi.export`） | — | src/modules/activities/handlers/activity.ts:18 |
| POST | `/api/activities/:id/restore` | JWT（handler 依目前角色限 admin） | 還原一筆可逆的活動紀錄 | frontend/src/api/activities.ts（useRestoreActivity.ts） | 0 | src/modules/activities/handlers/activity-restore.ts:144 |

中介層（非端點）：

| 方法 | 路徑 | 類型 | 作用 | 註冊位置 |
|------|------|------|------|----------|
| ALL | `/api/activities/:id/restore` | `.use()` 中介層 | `jwtAuth` + `requireIntId()` | src/modules/activities/handlers/activity.ts:21 |

## 12. 推播 (broadcasts)

所有路由經 `broadcastRouter.use('/*', jwtAuth)`（src/modules/broadcast/handlers/broadcast-main.ts:21）。非 admin 只能看到與發送自己建立的推播（`broadcastOwnerScope`）。

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/broadcasts` | JWT（擁有者範圍） | 推播列表 | frontend/src/api/broadcasts.ts | 676 | src/modules/broadcast/handlers/broadcast-main.ts:69 |
| POST | `/api/broadcasts` | JWT | 建立推播 | frontend/src/api/broadcasts.ts | 0 | src/modules/broadcast/handlers/broadcast-main.ts:46 |
| POST | `/api/broadcasts/preview` | JWT | 預覽受眾（目前限單一標籤） | frontend/src/api/broadcasts.ts | 0 | src/modules/broadcast/handlers/broadcast-main.ts:23 |
| GET | `/api/broadcasts/line-quota` | JWT | LINE 訊息額度快照 | frontend/src/api/broadcasts.ts | 1434 | src/modules/broadcast/handlers/broadcast-main.ts:80 |
| POST | `/api/broadcasts/line-quota/refresh` | JWT | 手動刷新 LINE 訊息額度 | frontend/src/api/broadcasts.ts | 0 | src/modules/broadcast/handlers/broadcast-main.ts:86 |
| GET | `/api/broadcasts/:id` | JWT（擁有者範圍） | 推播詳情 | frontend/src/api/broadcasts.ts | 16 | src/modules/broadcast/handlers/broadcast-main.ts:148 |
| GET | `/api/broadcasts/:id/recipients` | JWT（擁有者範圍） | 推播收件人列表（可依狀態篩選） | frontend/src/api/broadcasts.ts | 5 | src/modules/broadcast/handlers/broadcast-main.ts:92 |
| POST | `/api/broadcasts/:id/send` | JWT（擁有者範圍） | 發送推播 | frontend/src/api/broadcasts.ts | 0 | src/modules/broadcast/handlers/broadcast-main.ts:113 |

## 13. 自動回覆 (auto-reply)

四個子路由各自以 `use('/*', jwtAuth)` 驗證；寫入操作另經下方萬用字元 `requireAdmin()` 中介層。讀取操作指定 `teamId` 時，非 admin 必須屬於該團隊。

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/auto-reply/rules` | JWT + 團隊成員（`scope=global` 時不需 teamId） | 列出自動回覆規則 | `autoReplyContracts.getRules`（frontend/src/api/autoReply.ts） | 2 | src/modules/auto-reply/handlers/auto-reply-rules.ts:77 |
| POST | `/api/auto-reply/rules` | admin | 建立規則 | `autoReplyContracts.createRule`（frontend/src/api/autoReply.ts；useRuleEditor.ts） | 0 | src/modules/auto-reply/handlers/auto-reply-rules.ts:154 |
| PUT | `/api/auto-reply/rules/:id` | admin | 更新規則 | `autoReplyContracts.updateRule`（frontend/src/api/autoReply.ts；useRuleEditor.ts） | 0 | src/modules/auto-reply/handlers/auto-reply-rules.ts:265 |
| DELETE | `/api/auto-reply/rules/:id` | admin | 軟刪除規則 | `autoReplyContracts.deleteRule`（frontend/src/api/autoReply.ts；useRuleEditor.ts） | 0 | src/modules/auto-reply/handlers/auto-reply-rules.ts:367 |
| GET | `/api/auto-reply/schedules` | JWT + 團隊成員 | 團隊營業時間設定 | `autoReplyContracts.getSchedules`（frontend/src/api/autoReply.ts） | 3 | src/modules/auto-reply/handlers/auto-reply-schedules.ts:41 |
| POST | `/api/auto-reply/schedules` | admin | 批次 upsert 營業時間 | `autoReplyContracts.saveSchedules`（frontend/src/api/autoReply.ts；useScheduleEditor.ts） | 0 | src/modules/auto-reply/handlers/auto-reply-schedules.ts:72 |
| GET | `/api/auto-reply/logs` | JWT + 團隊成員 | 自動回覆紀錄（分頁，唯讀） | `autoReplyContracts.getLogs`（frontend/src/api/autoReply.ts） | 2 | src/modules/auto-reply/handlers/auto-reply-logs.ts:55 |
| GET | `/api/auto-reply/stats` | JWT + 團隊成員 | 自動回覆每日統計（唯讀） | `autoReplyContracts.getStats`（frontend/src/api/autoReply.ts） | 10 | src/modules/auto-reply/handlers/auto-reply-stats.ts:27 |

中介層（非端點）：

| 方法 | 路徑 | 類型 | 作用 | 註冊位置 |
|------|------|------|------|----------|
| POST | `/api/auto-reply/rules/*` | 萬用字元中介層 | `requireAdmin()`（規則寫入限 admin） | src/modules/auto-reply/handlers/auto-reply-rules.ts:74 |
| PUT | `/api/auto-reply/rules/*` | 萬用字元中介層 | `requireAdmin()` | src/modules/auto-reply/handlers/auto-reply-rules.ts:74 |
| DELETE | `/api/auto-reply/rules/*` | 萬用字元中介層 | `requireAdmin()` | src/modules/auto-reply/handlers/auto-reply-rules.ts:74 |
| POST | `/api/auto-reply/schedules/*` | 萬用字元中介層 | `requireAdmin()`（營業時間寫入限 admin） | src/modules/auto-reply/handlers/auto-reply-schedules.ts:38 |
| PUT | `/api/auto-reply/schedules/*` | 萬用字元中介層 | `requireAdmin()`（目前無對應的 PUT 端點） | src/modules/auto-reply/handlers/auto-reply-schedules.ts:38 |
| DELETE | `/api/auto-reply/schedules/*` | 萬用字元中介層 | `requireAdmin()`（目前無對應的 DELETE 端點） | src/modules/auto-reply/handlers/auto-reply-schedules.ts:38 |

## 14. 報表 (reports)

`checkReportsAccess` 委派給 `jwtAuth`。查看、產生、下載、刪除另經 PermissionService 的 `report` 權限檢查；agent 角色沒有任何 `report` 權限，因此實際只有 admin 能通過。

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/reports` | JWT + `report.read`（實際僅 admin） | 報表列表 | `reportContracts.list`（frontend/src/api/reports.ts；useReportDashboard.ts） | 2318 | src/modules/reports/handlers/reports-main.ts:96 |
| POST | `/api/reports` | JWT + `report` 產生權限 + 特殊類型限 admin（實際僅 admin） | 產生報表 | `reportContracts.generate`（frontend/src/api/reports.ts；ReportViewer.vue） | 0 | src/modules/reports/handlers/reports-main.ts:62 |
| GET | `/api/reports/stats` | admin | 報表統計 | `reportContracts.stats`（frontend/src/api/reports.ts；useReportDashboard.ts） | 605 | src/modules/reports/handlers/reports-main.ts:210 |
| POST | `/api/reports/batch` | admin | 報表批次操作 | `reportContracts.batch`（frontend/src/api/reports.ts；useReportDashboard.ts） | 0 | src/modules/reports/handlers/reports-main.ts:241 |
| GET | `/api/reports/:id` | JWT + `report.read`（實際僅 admin） | 報表詳情 | `reportContracts.details`（frontend/src/api/reports.ts；ReportViewer.vue） | 0 | src/modules/reports/handlers/reports-main.ts:280 |
| GET | `/api/reports/:id/download` | JWT + `report` 下載權限（實際僅 admin） | 下載報表檔 | `reportContracts.download`（frontend/src/api/reports.ts；useReportDashboard.ts） | 0 | src/modules/reports/handlers/reports-main.ts:123 |
| DELETE | `/api/reports/:id` | JWT + `report.delete`（實際僅 admin） | 刪除報表 | `reportContracts.delete`（frontend/src/api/reports.ts；useReportDashboard.ts） | 0 | src/modules/reports/handlers/reports-main.ts:170 |

`GET /api/reports` 30 天內 2318 次請求中只有 4 次為 2xx/3xx，`GET /api/reports/stats` 605 次中 6 次，與「實際僅 admin」一致。

## 15. 儀表板 (dashboard)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/dashboard/summary` | JWT（依對話可見範圍） | 儀表板摘要（KV 快取 60 秒） | `dashboardContracts.summary`（frontend/src/api/dashboard.ts） | 3374 | src/modules/dashboard/handlers/dashboard-main.ts:23 |
| GET | `/api/dashboard/message-volume` | JWT（依對話可見範圍） | 每日訊息量（`days` 為 7、30 或 90） | `dashboardContracts.messageVolume`（frontend/src/api/dashboard.ts） | 3179 | src/modules/dashboard/handlers/dashboard-main.ts:38 |

## 16. 頻道與整合 (channels & integrations)

`/api/channels` 與 `/api/channels/*` 皆經 `jwtAuth`（src/routes/pre-registry-routes.ts:103-104）。

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/channels` | JWT（admin 可看全部或以 `teamId` 篩選；其他人限主團隊） | 頻道整合列表 | `channelContracts.list`（frontend/src/api/channels.ts） | 54 | src/modules/integrations/handlers/channel-handler.ts:358 |
| POST | `/api/channels` | JWT（handler 限 admin） | 建立頻道整合 | `channelContracts.create`（frontend/src/api/channels.ts；ChannelConfigDialog.vue） | 0 | src/modules/integrations/handlers/channel-handler.ts:409 |
| PUT | `/api/channels/:id` | JWT（handler 限 admin） | 更新頻道設定 | `channelContracts.update`（frontend/src/api/channels.ts；useChannelManagement.ts、ChannelConfigDialog.vue） | 0 | src/modules/integrations/handlers/channel-handler.ts:235 |
| DELETE | `/api/channels/:id` | JWT（handler 限 admin） | 停用頻道（軟刪除） | `channelContracts.delete`（frontend/src/api/channels.ts；useChannelManagement.ts） | 0 | src/modules/integrations/handlers/channel-handler.ts:306 |
| POST | `/api/channels/:id/verify` | JWT（handler 限 admin） | 以儲存的憑證向平台驗證頻道 | `channelContracts.verify`（frontend/src/api/channels.ts；useChannelManagement.ts） | 0 | src/modules/integrations/handlers/channel-handler.ts:187 |
| GET | `/api/channels/:id/stats` | JWT（頻道須屬於使用者主團隊） | 頻道統計 | `channelContracts.getStats`（frontend/src/api/channels.ts；useChannelManagement.ts） | 0 | src/modules/integrations/handlers/channel-handler.ts:94 |
| GET | `/api/channels/:id/health` | JWT（頻道須屬於使用者主團隊） | 頻道健康狀態（KV 快取 60 秒） | `channelContracts.checkHealth`（frontend/src/api/channels.ts；wrapper 無引用） | 0 | src/modules/integrations/handlers/channel-handler.ts:134 |
| GET | `/api/integrations/shopee/authorize-url` | admin | 產生 Shopee 店鋪授權 URL | frontend/src/api/channels.ts（useShopeeChannel.ts） | 21 | src/modules/integrations/handlers/shopee-oauth.ts:54 |
| GET | `/api/integrations/shopee/oauth/callback` | 公開（以 KV 中的一次性 `state` 驗證） | Shopee OAuth 回呼：以 code 換取各店鋪 token 後導回頻道頁 | Shopee（OAuth redirect） | 9 | src/modules/integrations/handlers/shopee-oauth.ts:80 |

中介層（非端點）：

| 方法 | 路徑 | 類型 | 作用 | 註冊位置 |
|------|------|------|------|----------|
| ALL | `/api/channels` | `.use()` 中介層 | `jwtAuth`（僅精確路徑 `/api/channels`；子路徑由不在表中的 `ALL /api/channels/*` 負責） | src/routes/pre-registry-routes.ts:103 |

## 17. Webhook

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| POST | `/api/webhook` | 公開（`X-Line-Signature` 簽章驗證） | 接收 LINE Messaging API webhook 事件（委派 webhook.ts:59） | LINE | 791 | src/routes/pre-registry-routes.ts:74 |
| GET | `/api/webhook` | 公開 | 回傳「LINE Webhook endpoint is ready」說明 JSON | none found（scripts/utilities/check-line-webhook.ps1 引用此 URL，使用的方法 unverified） | 0 | src/routes/pre-registry-routes.ts:75 |
| POST | `/api/webhook/shopee` | 公開（Shopee push 簽章驗證） | 接收 Shopee push 事件 | Shopee | 28 | src/modules/integrations/handlers/webhook.ts:342 |
| ALL | `/api/webhooks/facebook` | 公開（GET：`hub.verify_token` 比對 `FB_VERIFY_TOKEN`；POST：HMAC 簽章驗證） | Facebook Messenger webhook 訂閱驗證與事件接收（委派 webhook.ts:161） | Facebook；scripts/validate-deployment.ps1 | 0 | src/routes/pre-registry-routes.ts:88 |

## 18. LIFF

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/liff/config` | 公開 | LIFF 前端初始化設定（LIFF ID、Bot ID） | frontend/public/liff.html、frontend/public/liff/team-join.html | 0 | src/modules/liff/handlers/liff.ts:129 |
| GET | `/api/liff/teams/:teamId` | 公開 | LIFF 頁顯示的團隊資訊 | frontend/public/liff/team-join.html | 0 | src/modules/liff/handlers/liff.ts:169 |
| POST | `/api/liff/assign-team` | 公開（身分取自 LINE ID token 驗證；IP 封鎖檢查） | 記錄客戶掃描團隊 QR Code 後的團隊指派 | frontend/public/liff/team-join.html | 0 | src/modules/liff/handlers/liff.ts:208 |
| POST | `/api/liff/welcome` | 公開（LINE ID token 驗證；IP 封鎖檢查） | 對已是好友的使用者送出歡迎訊息 | frontend/public/liff/team-join.html | 0 | src/modules/liff/handlers/liff.ts:375 |

中介層（非端點）：

| 方法 | 路徑 | 類型 | 作用 | 註冊位置 |
|------|------|------|------|----------|
| ALL | `/api/liff/assign-team` | `.use()` 中介層 | `liffBlockedIpGuard`：來源 IP 在 KV 封鎖名單時回 429 | src/modules/liff/handlers/liff.ts:117 |
| ALL | `/api/liff/welcome` | `.use()` 中介層 | `liffBlockedIpGuard` | src/modules/liff/handlers/liff.ts:118 |

## 19. WebSocket 與即時狀態 (websocket)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/websocket/connect` | JWT（`websocketAuth`，cookie access token） | 客服端 WebSocket 升級連線 | frontend/src/services/websocketClient.ts | 16377 | src/modules/websocket/handlers/websocket-main.ts:75 |
| POST | `/api/websocket/migration-config` | JWT（`websocketAuth`）+ handler 限 admin | 更新 WebSocket 遷移設定（含 `enableWebSocket` 開關，關閉需 `confirmDisable`） | scripts/reset-migration-config.sh | 0 | src/modules/websocket/handlers/websocket-main.ts:259 |
| GET | `/api/websocket/health` | 公開 | 輕量存活檢查（固定回 healthy） | .github/workflows/ci-cd.yml（`WS_HEALTH_URL`）、package.json（`health:check:ws`、`health:check:all`）、scripts/daily-health-check.sh | 0 | src/modules/websocket/handlers/websocket-health.ts:31 |
| GET | `/api/websocket/readiness` | 公開 | readiness 探針（固定回 ready） | scripts/deployment/test-websocket-migration.sh | 0 | src/modules/websocket/handlers/websocket-health.ts:57 |
| GET | `/api/websocket/liveness` | 公開 | liveness 探針 | scripts/deployment/test-websocket-migration.sh | 0 | src/modules/websocket/handlers/websocket-health.ts:63 |
| GET | `/api/websocket/migration-status` | JWT | 目前的遷移設定（不探測 Durable Object） | scripts/daily-health-check.sh、scripts/reset-migration-config.sh、scripts/setup-websocket-config.ts | 0 | src/modules/websocket/handlers/websocket-health.ts:37 |
| GET | `/api/websocket/metrics` | admin | 即時連線與分散式鎖指標 | frontend/src/views/WebSocketMonitoring.vue；scripts/daily-health-check.sh | 280 | src/modules/websocket/handlers/websocket-health.ts:72 |
| GET | `/api/websocket/metrics/history` | admin | 指標歷史（`range` 為 1h、6h、24h、7d） | `realtimeContracts.wsMetricsHistory`（frontend/src/api/presence.ts） | 100 | src/modules/websocket/handlers/websocket-health.ts:139 |
| GET | `/api/websocket/health-detail` | admin | 各 Durable Object 的詳細健康檢查 | frontend/src/views/WebSocketMonitoring.vue；package.json（`health:check:detail`） | 70 | src/modules/websocket/handlers/websocket-health.ts:156 |
| GET | `/api/team/presence` | JWT | 團隊成員上線狀態（KV 快取，15 秒新鮮度） | `realtimeContracts.teamPresence`（frontend/src/api/presence.ts） | 3977 | src/modules/websocket/handlers/team-presence.ts:35 |

中介層（非端點）：

| 方法 | 路徑 | 類型 | 作用 | 註冊位置 |
|------|------|------|------|----------|
| ALL | `/api/websocket/metrics` | `.use()` 中介層 | `jwtAuth` + `requireAdmin()` | src/routes/pre-registry-routes.ts:22 |
| ALL | `/api/websocket/metrics/history` | `.use()` 中介層 | `jwtAuth` + `requireAdmin()` | src/routes/pre-registry-routes.ts:23 |
| ALL | `/api/websocket/health-detail` | `.use()` 中介層 | `jwtAuth` + `requireAdmin()` | src/routes/pre-registry-routes.ts:24 |
| ALL | `/api/websocket/migration-status` | `.use()` 中介層 | `jwtAuth` | src/routes/pre-registry-routes.ts:25 |

## 20. 系統與設定 (system/settings)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/system/settings` | JWT | 讀取系統設定 | `systemContracts.settings`（frontend/src/api/system.ts） | 45 | src/handlers/system-settings-router.ts:17 |
| PUT | `/api/system/settings` | admin | 更新系統設定 | `systemContracts.updateSettings`（frontend/src/api/system.ts） | 0 | src/handlers/system-settings-router.ts:18 |
| GET | `/api/system/integrations/runtime-status` | admin | 伺服器實際使用的整合憑證狀態（不回傳密鑰） | frontend/src/api/channels.ts | 7 | src/handlers/system-settings-router.ts:19 |
| GET | `/api/system/api-status` | admin | API 監控：基礎設施探測、頻道檢查、各端點指標（KV 快取 60 秒） | frontend/src/composables/useApiMonitorController.ts | 0 | src/handlers/system-settings-router.ts:22 |
| GET | `/api/system/stats` | JWT | 系統統計（訊息、客戶、對話、線上客服數） | `systemContracts.stats`、`systemContracts.dashboardStats`（frontend/src/api/system.ts） | 80 | src/modules/system/handlers/system-main.ts:48 |
| GET | `/api/system/config-check` | admin | 檢查關鍵環境變數（如 `FRONTEND_URL`、`BACKEND_URL`）是否已設定 | scripts/validate-configuration.ts | 0 | src/routes/pre-registry-routes.ts:47 |

`getConfigCheck` 的 JSDoc（src/modules/system/handlers/health-main.ts:84）寫著 `@public`，但路由註冊時掛了 `jwtAuth` + `requireAdmin()`，以註冊為準。

## 21. 健康檢查與探針 (health & probes)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/system/health` | 公開 | 健康檢查，含 D1 `SELECT 1` | .github/workflows/ci-cd.yml（`HEALTH_URL`）、package.json（`health:check`、`health:check:all`） | 27 | src/modules/system/handlers/system-main.ts:25 |
| GET | `/api/health/health` | 公開 | 基本健康檢查（回傳 status、version、environment） | scripts/emergency-rollback.ps1 | 0 | src/modules/system/handlers/health-router.ts:17 |
| GET | `/api/health/system` | JWT | 完整系統健康檢查 | frontend/src/api/system.ts | 25 | src/modules/system/handlers/health-router.ts:30 |
| GET | `/api/monitoring/health` | 公開 | 只回報行程內 circuit breaker 狀態，不呼叫 Durable Object | none found（僅 tests/unit/security/monitoring-health-public.test.ts） | 0 | src/modules/monitoring/handlers/monitoring-main.ts:24 |

## 22. 資料備份 (data/backup)

所有路由經 `backupHandler.use('*', jwtAuth, requireRole('admin'))`（src/modules/data/handlers/backup.ts:33）。

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/api/data/backup` | admin | 列出 R2 備份、最近一次自動備份與排程/保留政策 | frontend/src/api/backup.ts（DataBackup.vue） | 16 | src/modules/data/handlers/backup.ts:164 |
| POST | `/api/data/backup/run` | admin | 立即將完整 D1 備份到 R2 `manual/` | frontend/src/api/backup.ts | 0 | src/modules/data/handlers/backup.ts:192 |
| GET | `/api/data/backup/download` | admin | 下載指定 key 的備份檔 | frontend/src/api/backup.ts | 0 | src/modules/data/handlers/backup.ts:218 |

## 23. 管理 (admin)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| POST | `/api/admin/migrations/backfill-legacy-filenames` | admin（`adminMigrationsHandler.use('*', jwtAuth, requireAdmin())`） | 補齊舊 `file_attachments` 缺少副檔名的 filename（預設 dry-run，以 `limit`/`cursor` 分批） | none found | 0 | src/modules/system/handlers/admin-migrations.ts:35 |

## 24. 其他 (misc)

| 方法 | 路徑 | 驗證 | 用途 | 呼叫者 | 30 天請求數 | Handler |
|------|------|------|------|--------|------------:|---------|
| GET | `/` | 公開 | 非 API 頁面：回傳服務問候 JSON（message、timestamp、version） | none found | 514 | src/index.ts:152 |

---

## 25. 雖無流量仍刻意保留 (Kept on purpose despite no traffic)

依據：30 天請求數為 0（或極低）的端點，加上程式碼與呼叫者搜尋結果。只列出能從程式碼或流量資料佐證的理由。

### 25.1 運維探針（由腳本或 CI 呼叫，不經前端）

| 路由 | 30 天請求數 | 保留理由 |
|------|------------:|----------|
| `GET /api/websocket/health` | 0 | .github/workflows/ci-cd.yml 的 `WS_HEALTH_URL`、package.json `health:check:ws` / `health:check:all`、scripts/daily-health-check.sh |
| `GET /api/websocket/liveness` | 0 | scripts/deployment/test-websocket-migration.sh |
| `GET /api/websocket/readiness` | 0 | scripts/deployment/test-websocket-migration.sh |
| `GET /api/websocket/migration-status` | 0 | scripts/daily-health-check.sh、scripts/reset-migration-config.sh、scripts/setup-websocket-config.ts |
| `GET /api/health/health` | 0 | scripts/emergency-rollback.ps1 |
| `GET /api/system/config-check` | 0 | scripts/validate-configuration.ts |
| `GET /api/monitoring/health` | 0 | handler 註解說明這是不呼叫 Durable Object 的公開 liveness 端點；repo 內只有單元測試引用，外部呼叫者 unverified |

`GET /api/system/health`（27 次，CI `HEALTH_URL`）與 `GET /api/health/system`（25 次）在窗口內有流量，不屬於本節。

### 25.2 緊急開關與一次性作業

| 路由 | 30 天請求數 | 保留理由 |
|------|------------:|----------|
| `POST /api/websocket/migration-config` | 0 | WebSocket 遷移設定的寫入端點，可將 `enableWebSocket` 設為 false（需 `confirmDisable`），作為緊急關閉開關；scripts/reset-migration-config.sh 呼叫 |
| `POST /api/admin/migrations/backfill-legacy-filenames` | 0 | 一次性 backfill，預設 dry-run、可分批續跑；是否已全部完成 unverified |

### 25.3 無 UI 但為唯一途徑

| 路由 | 30 天請求數 | 保留理由 |
|------|------------:|----------|
| `PUT /api/teams/agent-teams/:agentId/role/:teamId` | 0 | 唯一會更新既有成員 `role_in_team` 的端點（`AgentTeamsService.updateAgentTeamRole` 只有此處呼叫；`POST /api/teams/:id/members/batch` 會略過已在團隊的成員）。前端 wrapper `updateAgentTeamRole` 存在但沒有任何呼叫處 |

### 25.4 `/api/conversations/:id/messages*` 舊路徑家族

與 `ALL /api/customer-conversations/:id/messages` 功能重疊，刻意留待另案審查，因為窗口內仍有少量流量：`GET /api/conversations/:id/messages` 2 次、`POST /api/conversations/:id/messages` 2 次、`DELETE /api/conversations/:id/messages/:messageId` 10 次。前端仍有呼叫：`messageApi.list` / `listPaginated` / `send`（stores/conversations.ts、stores/conversations/cacheStrategy.ts）、`messageApi.search`（MessageSearch.vue）、`messageApi.recallMessage`（useConversationActions.ts）。同家族中 `GET /api/conversations/:id/messages/search` 為 0 次但有 UI 呼叫處；`GET /api/conversations/:id/messages/:messageId`、`PUT /api/conversations/:id/messages/:messageId`、`PUT /api/conversations/:id/messages/read`、`PUT /api/conversations/:id/messages/:messageId/read` 為 0 次，且前端 wrapper 沒有任何呼叫處。

### 25.5 外部平台與客戶端入口

| 路由 | 30 天請求數 | 保留理由 |
|------|------------:|----------|
| `ALL /api/webhooks/facebook` | 0 | Facebook Messenger webhook 入口（訂閱驗證 + 事件接收）；由平台呼叫，無流量不代表不需要 |
| `GET /api/webhook` | 0 | LINE webhook 路徑的 GET 說明回應；呼叫者 none found |
| `GET /api/liff/config`、`GET /api/liff/teams/:teamId`、`POST /api/liff/assign-team`、`POST /api/liff/welcome` | 0 | 客戶掃描團隊 QR Code 後的 LIFF 頁面（frontend/public/liff/team-join.html、frontend/public/liff.html）使用 |

### 25.6 偶發但仍有 UI 的操作

以下端點 30 天內為 0 次，但前端有實際呼叫處（管理或低頻操作）：

- 驗證：`POST /api/auth/change-password`、`PUT /api/auth/me`
- 團隊與成員：`PUT /api/teams/:id`、`DELETE /api/teams/:id`、`POST /api/teams/:id/members/bulk-remove`、`POST /api/teams/:id/qr-code/liff`、`GET /api/teams/agent-teams/:agentId`、`POST /api/teams/agent-teams/:agentId/join`、`POST /api/teams/agent-teams/:agentId/join-multiple`、`DELETE /api/teams/agent-teams/:agentId/leave/:teamId`、`PUT /api/teams/agent-teams/:agentId/primary/:teamId`、`POST /api/teams/members`、`GET /api/teams/members/check-email`、`PUT /api/teams/members/:memberId`、`DELETE /api/teams/members/:memberId`、`PUT /api/teams/members/:memberId/role`、`PUT /api/teams/members/:memberId/status`、`POST /api/teams/members/:memberId/reset`、`POST /api/teams/members/bulk-delete`、`POST /api/teams/members/bulk-update`、`POST /api/teams/members/batch-edit`、`POST /api/teams/members/batch-edit/undo`
- 對話：`POST /api/conversations/:id/unassign`、`POST /api/conversations/bulk`
- 客戶與標籤：`PUT /api/customers/:customerId/tags`、`PUT /api/tags/:id`、`DELETE /api/tags/:id`、`GET /api/tags/:id/stats`、`GET /api/tags/:id/customers`
- 檔案與匯出：`POST /api/files/upload`、`DELETE /api/files/:fileId`、`GET /api/files/line-proxy/:lineMessageId`、`GET /api/messages/export`
- 通知與活動：`PUT /api/notifications/settings`、`DELETE /api/notifications/:id`、`POST /api/activities/:id/restore`
- 推播：`POST /api/broadcasts`、`POST /api/broadcasts/preview`、`POST /api/broadcasts/line-quota/refresh`、`POST /api/broadcasts/:id/send`
- 自動回覆：`POST /api/auto-reply/rules`、`PUT /api/auto-reply/rules/:id`、`DELETE /api/auto-reply/rules/:id`、`POST /api/auto-reply/schedules`
- 報表：`POST /api/reports`、`POST /api/reports/batch`、`GET /api/reports/:id`、`GET /api/reports/:id/download`、`DELETE /api/reports/:id`
- 頻道：`POST /api/channels`、`PUT /api/channels/:id`、`DELETE /api/channels/:id`、`POST /api/channels/:id/verify`、`GET /api/channels/:id/stats`
- 系統與備份：`PUT /api/system/settings`、`GET /api/system/api-status`、`POST /api/data/backup/run`、`GET /api/data/backup/download`

### 25.7 零流量且未找到呼叫者（未列入保留理由，供後續審查）

- `GET /api/customers/:customerId`：前端與腳本皆未引用。
- `GET /api/channels/:id/health`：contract 與 wrapper `checkHealth` 存在，但沒有呼叫處。
- 第 25.4 節所列 `/api/conversations/:id/messages*` 中 wrapper 無引用的 4 條。

另外，`edge_routes.tsv` 中有兩列不在路由表內：`GET /api/analytics/comparison/cache/stats`（50 次）與 `GET /api/analytics/comparison/preset/conversation`（20 次）。這兩條已於 2026-12-01 隨 analytics 模組一起刪除，故不列入本表。

---

## 26. 如何重新產生 (How to regenerate)

路由清單來自執行期，不是從原始碼 grep：在 Bun 下 import `src/index.ts`，以 Bun plugin 把 `cloudflare:workers` 模組替換成空殼（`DurableObject`、`WorkerEntrypoint`、`RpcTarget`、`env`），攔截 `Hono.prototype.route` 找出根 Hono app，讀取它的 `routes`，去重後輸出 `METHOD /path`，並略過路徑以 `*` 結尾的 `ALL` 行。

```bash
bun <scratchpad>/dump-routes.ts "$PWD" > routes.txt
```

- 傾印腳本 `dump-routes.ts` 目前放在 repo 外（工作階段的 scratchpad），**尚未 commit**；本文件的「Handler」欄與中介層鏈另以同樣方式在 import 時記錄每次 `addRoute` 的呼叫堆疊，並以根 app 的 `router.match()` 取得每條路由實際執行的中介層順序，該腳本同樣未 commit。
- 30 天請求數來自正式環境 edge 統計（`edge_routes.tsv`，2026-11-01..2026-12-01），未附在 repo 中。
- 更新本表後，請用腳本從表格列擷取所有 `METHOD /path`，與新的傾印結果比對，兩者集合必須完全相同。
