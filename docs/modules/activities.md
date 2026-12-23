# Activities 模組 — 全系統稽核日誌

> **位置**: `src/modules/activities/`  
> **角色**: 紀錄「誰在何時對什麼做了什麼」 — 合規、除錯、責任追溯都靠它。

---

## 1. 這個模組是什麼？

系統裡幾乎每個動作（登入、建對話、改設定、加標籤、傳檔）都會自動寫一筆活動紀錄到 `activities` 表，包含使用者、動作、資源、時間、IP、User-Agent。它是合規稽核與除錯的最後一道防線。

## 2. 解決什麼問題？

| 場景 | Activities 模組做什麼 |
|---|---|
| 客戶投訴「某客服改了我的標籤」 | 查 activity log 看誰改的 |
| 想看哪些動作最常被執行 | `GET /api/activities/overview`（admin） |
| 某個操作做錯了想復原 | `POST /api/activities/:id/restore`（admin，僅限可逆紀錄） |

## 3. 主要功能

- **時序日誌**：建立 / 更新 / 刪除 / 登入 / 登出 等動作
- **角色可見性**：admin 看全部；agent 只看自己的
- **總覽報表**：總數、動作分布、資源分布、role 分布（admin）
- **復原**：可逆紀錄可透過 restore 端點還原（見文末）

### 管理操作的紀錄內容

| 操作 | action | details 重點 |
|---|---|---|
| 重設他人密碼 | `user_update` | `event: 'password_reset'`、`targetName`；不含密碼 |
| 更新 / 停用渠道 | `integration_update` / `integration_delete` | `changes`；憑證只記「已更新」，不記內容 |
| 自動回覆規則 | `auto_reply_rule_create` / `_update` / `_delete` | `ruleName`、`changes` |
| 營業時間 | `auto_reply_schedule_update` | `changes`，每個有變動的星期一筆 |
| 系統設定 | `settings_update` | `changes`，只列真正改變的設定 |
| 客戶貼標 | `tag_assign` | `changes`、`previousTagIds` |
| 刪除檔案 | `file_delete` | `filename` |
| 登入失敗 | `user_login_failed` | `targetName`、`reason`、`failureCount`、`lastAttemptAt` |
| 客戶加入 / 封鎖 LINE | `customer_followed` / `customer_unfollowed` | `customerName`、`teamName`、`source` |
| 手動備份 / 下載備份 | `system_backup` / `system_backup_download` | `key`、`size` |
| 補回處理失敗的客戶訊息 | `inbound_messages_replay` | `count` |

`changes` 是 `{ field, old?, new? }` 陣列，用 `utils/diff-changes.ts` 產生，詳細面板會顯示成「舊值 → 新值」。
**絕對不要把憑證傳進 `diffChanges`**，它會原樣存下。操作者資訊用 `utils/activity-meta.ts` 的 `activityMeta(c)`。
這些紀錄大多可以還原，見文末；沒有實際改變任何東西的儲存不會留下紀錄。

**登入失敗**不用登入就能觸發，所以有上限：同一帳號、同一 IP 每 15 分鐘只有一筆，重複的只累加 `failureCount`。
帳號不存在時不記下輸入的內容（可能是誤打的密碼），且每 15 分鐘最多 50 筆。被限流擋下的嘗試不會計入。
webhook 與排程寫入的紀錄操作者是 `system`；收到的訊息不記，`messages` 表已經有了。

### 不能還原的操作

| 操作 | 原因（`details.irreversibleReason`，畫面會顯示） |
|---|---|
| 重設密碼 | 不保存舊密碼 |
| 更換渠道憑證 | 不保存舊憑證 |
| 刪除檔案 | 永久刪除 |
| 還原本身 | 重新做一次原操作即可 |

登入、登出、備份、已送出的廣播沒有可以還原的狀態。

還原期限是 7 天（`RESTORE_WINDOW_DAYS`，操作當下寫入紀錄，修改後只影響新操作）；刪除成員是 30 天（`MEMBER_RETENTION_DAYS`），過期後由每晚排程永久清除帳號。

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `ActivityLog.vue` | 主頁面（時間軸、篩選） |
| `ActivityTimeline.vue` / `ActivityTimelineItem.vue` | 時間軸視圖 |
| `ActivityDetailPanel.vue` | 單筆詳細展開 |
| `ActivityFilterPills.vue` / `ActivityPagination.vue` | 篩選與分頁 |
| `ActivityStatsCards.vue` | 上方統計卡 |

## 5. 主要 API 端點

| 方法 | 路徑 | 驗證 | 用途 |
|---|---|---|---|
| GET | `/api/activities` | JWT（非 admin 只看自己的紀錄） | 列表 + 篩選 + 分頁 |
| GET | `/api/activities/overview` | JWT（handler 限 admin） | 總覽 |
| GET | `/api/activities/export` | JWT（非 admin 只匯出自己的紀錄） | 匯出 CSV，篩選同列表；超過 5,000 筆回 400 `EXPORT_TOO_LARGE`，不截斷 |
| POST | `/api/activities/:id/restore` | JWT（handler 依目前角色限 admin） | 復原一筆可逆紀錄 |

## 6. 涉及的 Durable Objects

**不直接使用 DO**。純資料庫驅動。

## 7. 邊界案例與小細節

- **隱式使用者過濾**：非 admin 即使傳 `?userId=other` 也只會回自己的
- **失敗不抛錯**：寫 log 失敗只回 null，不影響主業務（fail-open）
- **details 欄位是 JSON 字串**：複雜內容（如批次結果）序列化後存
- **沒有 updated_at**：活動是不可變紀錄
- **resourceId 可為 null**：系統級動作（如備份）沒有單一資源

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| Agent 看不到某些紀錄 | 預期行為（只能看自己）；用 admin 帳號驗證 |
| 紀錄太多查詢變慢 | 縮小篩選範圍；確認 D1 索引 |
| 時間對不上 | 全用 UTC ISO 8601；前端要做時區轉換 |

---

**相關模組**：[auth](./auth.md)（登入登出來源）、[notifications](./notifications.md)（部分動作觸發通知）

## Activity Restore

- `ActivityCapture` creates reversible activity INSERT statements with `previousState`, `newState`, `restorePolicy`, `restoreHandler`, and `restoredByActivityId` metadata.
- `RestoreRegistry` (`services/restore-registry.ts`) maps a `details.restoreHandler` key to a `RestoreHandler` with `buildMutation()` (one statement or several) and `getCurrentState()`, plus optional hooks: `blockedBy()` for a reason that even a forced restore cannot overcome (422 with that code), `afterRestore()` for the caches, sockets and events the original operation also updates (its failure is only logged), and `affectsCallerAccess()`, which refuses a restore of the caller's own role or status with 403 `CANNOT_RESTORE_SELF`. Multi-row handlers live in `services/restore-snapshots.ts`.
- To make a new operation reversible, spread `reversibleDetails({ restoreHandler, previousState, newState })` (`utils/reversible.ts`) into its activity details; use `irreversibleDetails(reason)` when it cannot be undone. Import the registry from its own file, not from `@modules/activities`: the barrel is loaded by every module that writes a log.
- Member and membership operations use `trackMemberChanges()` (`services/member-changes.ts`), which records only the fields that changed, so later changes to other fields survive a restore.
- Every restorable operation needs a case in `tests/integration/handlers/activity-restore-roundtrip.integration.test.ts`.
- `POST /api/activities/:id/restore` performs policy validation, permission checks, expiry checks, idempotency checks, mid-air conflict detection, CAS slot acquisition, D1 batch dispatch, and broadcast. The mutation is built before the slot is claimed (an unusable recorded state returns 422 `INVALID_RESTORE_STATE`), and the slot is finalized inside the same batch. Afterwards it sends `resource.restored`, plus the conversation or customer event the original operation sends; a restored assignment also re-checks WebSocket access.

Write sites that emit reversible logs today:

| Restore handler key | File |
|---------------------|------|
| `tag.create`, `tag.update`, `tag.delete` | `src/modules/tags/services/tag-service.ts` |
| `team.create`, `team.update`, `team.delete` | `src/modules/teams/handlers/team-crud.ts` |
| `team_member.remove` | `src/modules/teams/services/team-service.ts` (`removeMember` has no caller today, so nothing emits it) |
| `conversation.assign`, `conversation.unassign`, `conversation.transfer` | `src/modules/conversations/handlers/conversation-assignment.ts` |
| `customer.update` | `src/modules/customer/handlers/customer-main.ts` |
| `agent.update` | `src/modules/auth/handlers/auth-main.ts` |
| `members.update` | `src/modules/teams/handlers/members.ts`, `agent-teams.ts`, `team-members.ts` |
| `conversation.close`, `conversation.reopen` | `src/modules/conversations/services/conversation-close-service.ts` |
| `message.update` | `src/modules/conversations/handlers/conversation-messages.ts` |
| `customer.tags` | `src/modules/customer/handlers/customer-tags.ts` |
| `settings.update` | `src/modules/system/handlers/system-settings.ts` |
| `channel.update` | `src/modules/integrations/handlers/channel-handler.ts` |
| `auto_reply.rule`, `auto_reply.schedule` | `src/modules/auto-reply/handlers/` |

Deleting a team removes its members and returns its conversations to the shared pool (`teams/services/team-release.ts`); restoring it puts both back, except members deleted and conversations reassigned since. Undoing the creation of a team that is in use is refused (422 `TEAM_IN_USE`).

Undoing a creation retires the record (soft delete, or deactivation for members and channels); it is never erased.

Other keys in the registry have no write site emitting them.

RESTORE logs use the caller from the current JWT context, not the actor from the original activity. This keeps audit attribution clear: the original operation and the restore operation may be performed by different users.

`details.restoredByActivityId` is the idempotency marker:

- `null`: not restored.
- `-1`: restore currently in progress.
- positive activity id: already restored by that RESTORE activity.
