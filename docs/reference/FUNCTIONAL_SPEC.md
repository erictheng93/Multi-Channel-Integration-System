# Multi-Channel Integration System Functional Specification

**Canonical status:** This document is the functional truth source for product capabilities.  
**Created:** 2026-05-21  
**Scope:** User-facing features, module responsibilities, primary UI entry points, API surfaces, realtime behavior, and known implementation/documentation gaps.

## 1. How To Use This Document

Use this file before README, legacy guides, or generated reports when answering "what does the system support?".

The source hierarchy is:

1. This file: canonical functional scope and current caveats.
2. `docs/reference/api/ROUTE_TABLE.md` (generated from the runtime route table), `src/index.ts`, `src/routes/pre-registry-routes.ts`, `src/core/route-config.ts`, and `src/modules/**/handlers`: route truth.
3. `frontend/src/router/index.ts`, `frontend/src/components/ui/SidebarNav.vue`, `frontend/src/api/*`, and `shared/api-contracts/*`: UI/API client truth.
4. `docs/modules/*.md`: module manuals and design context.
5. Legacy guides under `docs/guides`, `docs/reference/standards`, and `docs/history`: background only unless validated against code.

`docs/reference/api/API_REFERENCE.md` is a navigation-level API index. The API tables below list each feature's endpoints; `docs/reference/api/ROUTE_TABLE.md` is the complete list with auth requirements.

## 2. Product Summary

The system is a multi-channel customer support platform for centralized conversation handling across LINE OA, Facebook Messenger, and Shopee chat. It supports team-scoped customer service, realtime updates, message operations, tagging, broadcasts, auto-reply rules, reporting, monitoring, data export, and backup.

The current role model is dual-layer:

- System role: `admin` or `agent`.
- Team role: `member`, `lead`, or `supervisor`, stored per team.
- JWT embeds `primaryTeamId`, `allowedTeamIds[]`, and `teamRoles{}`.
- Conversation assignment is team-only in v4. Individual-agent assignment has been removed from the main workflow.

## 3. Feature Coverage Map

| Area | Status | Canonical Modules |
|---|---|---|
| Authentication | Implemented | Auth |
| Team management and multi-team membership | Implemented | Teams, Auth |
| Conversation management, assignment, transfer | Implemented | Conversations, WebSocket |
| Messaging, attachments, search, recall | Implemented | Conversations, Customer Conversations, File Management |
| Recall window (delayed delivery) | Implemented (no separate HTTP API) | Conversations, `DelayedMessageBuffer` Durable Object |
| Customer profiles and tags | Implemented | Customer, Tags |
| Broadcasts | Implemented | Broadcast |
| Auto-reply rules, schedules, logs | Implemented | Auto-Reply, Integrations |
| Realtime updates and notifications | Implemented | WebSocket, Notifications |
| Channel integrations and LIFF QR binding | Implemented | Integrations, LIFF, Teams |
| Dashboard and reports | Implemented | Dashboard, Reports |
| Data export and backup | Implemented | Messaging (export), Data (backup) |
| Activity audit logs | Implemented; export route gap exists | Activities |
| Monitoring, health, queues | Implemented | Monitoring, System, WebSocket, Queue |

## 4. User-Facing Navigation

The main frontend feature entry points are:

| UI Route | Feature |
|---|---|
| `/dashboard` | Dashboard summary and message volume |
| `/conversations` | Conversation list, filters, bulk actions, export entry |
| `/conversations/:id` | Conversation detail, messages, attachments, assignment state, export dialog |
| `/tags` | Customer tag management |
| `/broadcasts` | Broadcast messages |
| `/notifications` | Notification list |
| `/profile` | Own profile and password change |
| `/data/export` | Data management: conversation record export |
| `/data/backup` | Data backup (admin) |
| `/reports/*` | Report dashboard, templates, generation, report viewer |
| `/team` | Team, member, QR, and password management (admin) |
| `/channels` | Channel integrations, including Shopee authorization (admin) |
| `/auto-reply` | Auto-reply rules, business schedules, trigger logs (admin) |
| `/activities` | Activity log (admin) |
| `/settings/*` | General settings, advanced settings, system health (admin) |
| `/monitoring/api` | API monitor (admin) |
| `/monitoring/websocket` | WebSocket monitoring (admin) |

Admin-only pages are marked `meta.requiresAdmin` in `frontend/src/router/index.ts`.

## 5. Core Functional Specification

### 5.1 Authentication

Auth handles login, token refresh, logout, profile retrieval and update, password changes, and session tracking.

Capabilities:

- Email/password login.
- Access token (2 hours) and refresh token (7 days) delivered as HttpOnly cookies; unsafe methods require the `X-CSRF-Token` header.
- Refresh token rotation with reuse detection.
- Refresh re-reads DB team membership so team changes can take effect.
- Multi-team role claims in JWT.
- Password policy support: `changeable`, `unchangeable`, `must_change`.
- Temporary password-change tokens for forced password change.
- Session storage in KV.
- Login rate limiting per client and per account.
- Legacy password hashes are verified and upgraded to bcrypt on login.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/auth/login` | Login |
| POST | `/api/auth/refresh` | Refresh access token |
| POST | `/api/auth/logout` | Logout |
| GET/PUT | `/api/auth/me` | Current user / update own `displayName` |
| POST | `/api/auth/change-password` | User password change |

### 5.2 Team Management

Teams organize customer service work. A user may belong to multiple teams with independent roles in each team.

Capabilities:

- Team list (with member count), create, update, and soft delete.
- Multi-team membership through `agent_teams`.
- Per-team role assignment and primary-team designation.
- Team-scoped access checks and role hierarchy.
- Member account list, create, edit, status change, role change, delete (admin).
- Bulk member delete, bulk member update, batch edit, and undo.
- Duplicate email checking before creation.
- Password reset with password policy.
- Team LIFF QR code generation and scan stats.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET/POST | `/api/teams` | List/create teams |
| PUT/DELETE | `/api/teams/:id` | Team update/delete |
| GET | `/api/teams/:id/members` | Team members list |
| POST | `/api/teams/:id/members/batch` | Batch add members |
| POST | `/api/teams/:id/members/bulk-remove` | Batch remove members |
| GET/POST | `/api/teams/members` | Cross-team member list/create |
| GET | `/api/teams/members/check-email` | Duplicate email check |
| PUT | `/api/teams/members/:memberId/status` | Member active status |
| PUT | `/api/teams/members/:memberId/role` | Member role |
| PUT/DELETE | `/api/teams/members/:memberId` | Member update/delete |
| POST | `/api/teams/members/bulk-delete` | Bulk delete members |
| POST | `/api/teams/members/bulk-update` | Bulk update members |
| POST | `/api/teams/members/batch-edit` | Batch edit members |
| POST | `/api/teams/members/batch-edit/undo` | Undo batch edit |
| POST | `/api/teams/members/:memberId/reset` | Reset password |
| GET | `/api/teams/agent-teams/:agentId` | List agent memberships |
| POST | `/api/teams/agent-teams/:agentId/join` | Add agent to team |
| POST | `/api/teams/agent-teams/:agentId/join-multiple` | Add agent to multiple teams |
| DELETE | `/api/teams/agent-teams/:agentId/leave/:teamId` | Remove agent from team |
| PUT | `/api/teams/agent-teams/:agentId/role/:teamId` | Update per-team role |
| PUT | `/api/teams/agent-teams/:agentId/primary/:teamId` | Set primary team |
| GET | `/api/teams/agent-teams/team/:teamId/members` | Members through agent-teams service |
| GET/POST | `/api/teams/:id/qr-code/liff` | LIFF QR code |
| GET | `/api/teams/:id/qr-code/liff/stats` | LIFF QR stats |

Current caveats:

- There is no email invitation flow; member accounts are created by an admin.
- QR is for customer/team binding through LIFF, not a staff invitation mechanism.

### 5.3 Conversations

Conversations are the main customer service work unit. They track status, priority, team assignment, tags, messages, and transfer history.

Capabilities:

- Conversation list, filter, pagination, and detail, limited to the caller's visible conversations (assigned to the caller's teams, plus the unassigned shared pool; admins see all).
- Conversation statistics and waiting list.
- Status values: `active`, `assigned`, `pending`, `in-progress`, `waiting`, `closed`; a closed conversation reopens on the next inbound message.
- Close and reopen.
- Team-only assignment and unassignment.
- Cross-team transfer with `conversation_transfers` audit history.
- Bulk operations: `assign`, `close`, `reopen`, `set_priority`, `add_tags`, `remove_tags`.
- Priority: `low`, `normal`, `high`, `urgent`.
- Per-user read/unread state.
- Conversation messages and attachments route integration.
- Latest message preview and cache coordination.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/conversations` | List/filter/paginate |
| GET | `/api/conversations/stats` | Visible conversation stats |
| GET | `/api/conversations/waiting` | Conversations waiting for reply |
| GET | `/api/conversations/:id` | Detail |
| POST | `/api/conversations/bulk` | Bulk operations |
| POST | `/api/conversations/:id/assign` | Assign team |
| POST | `/api/conversations/:id/unassign` | Unassign |
| POST | `/api/conversations/:id/transfer` | Cross-team transfer |
| POST | `/api/conversations/:id/close` | Close |
| POST | `/api/conversations/:id/reopen` | Reopen |
| PUT | `/api/conversations/:id/read` | Mark read |
| PUT | `/api/conversations/:id/unread` | Mark unread |
| POST | `/api/conversations/:id/attachments` | Upload attachment before sending |

Current caveats:

- Individual-agent assignment is not part of v4 workflow. Any old personal assignment behavior must be treated as removed or legacy-only.
- Conversations cannot be deleted. There is no delete handler, bulk action or UI.

### 5.4 Messaging

Message operations are split between the conversation message routes and the message export routes. There is no general `/api/messages` CRUD API.

Capabilities:

- Conversation message listing (paginated) and send, through `/api/customer-conversations/:id/messages` (used by the conversation view) and the older `/api/conversations/:id/messages` family.
- Message search within a conversation.
- Message edit (sender or admin) and recall (sender or admin), using `isRecalled` and `recalledAt`.
- Attachments through R2-backed file handling.
- Export messages as JSON, CSV, or TXT.
- Frontend can generate PDF exports client-side by fetching JSON export data.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET/POST | `/api/customer-conversations/:id/messages` | List/send messages (one `ALL` route) |
| GET/POST | `/api/conversations/:id/messages` | List/send messages (older route family) |
| GET | `/api/conversations/:id/messages/search` | Search within a conversation |
| GET/PUT/DELETE | `/api/conversations/:id/messages/:messageId` | Read/edit/recall one message |
| PUT | `/api/conversations/:id/messages/read` | Mark all messages read |
| PUT | `/api/conversations/:id/messages/:messageId/read` | Mark one message read |
| GET | `/api/messages/export` | Export messages |
| GET | `/api/messages/export/count` | Export count and truncation estimate |
| GET | `/api/messages/export/agents` | Export filter agents |

Export behavior:

- Backend accepts `format=json`, `format=csv`, and `format=txt`.
- Frontend accepts `json`, `csv`, `txt`, and `pdf`; PDF is produced client-side after fetching JSON.
- Export filters include conversation, date range, customer, agent, and limit.

Current caveat:

- The `/api/conversations/:id/messages*` family overlaps `/api/customer-conversations/:id/messages` and is kept for review; see `ROUTE_TABLE.md` §25.4.

### 5.5 Data Management

Data management is the user-facing export and backup workflow.

Capabilities:

- Sidebar entry under `/data/export`.
- Export conversation records for backup, analysis, and archival.
- Choose JSON, CSV, TXT, or PDF in the frontend.
- Date range and limit controls.
- Uses the messaging export API for actual data retrieval.
- `/data/backup` (admin): list R2 backups, run a full D1 backup to R2 on demand, and download a backup file.

Primary frontend files:

- `frontend/src/views/DataManagement.vue`
- `frontend/src/components/data-management/DataExport.vue`
- `frontend/src/components/data-management/DataBackup.vue`
- `frontend/src/components/conversation/ExportDialog.vue`
- `frontend/src/api/export.ts`
- `frontend/src/api/backup.ts`

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/data/backup` | List backups and backup policy |
| POST | `/api/data/backup/run` | Run a manual backup |
| GET | `/api/data/backup/download` | Download a backup file |

Current caveat:

- Export has no backend module of its own. The feature is composed from frontend UI plus `/api/messages/export`. Backup lives in `src/modules/data`.

### 5.6 Recall Window (Delayed Delivery)

Outbound agent messages can be held for a short recall window before they are delivered to the channel.

Capabilities:

- The window is the system setting `advanced.recallWindowSeconds` (allowed values 0, 5, 10, 15, 30, 60, 120, 300 seconds; 0 = off, the default), edited on `/settings/advanced`.
- While the window is open, the message is buffered in the `DelayedMessageBuffer` Durable Object (class `DelayedMessageScheduler`), which delivers it when its alarm fires.
- Recalling a buffered message (`DELETE /api/conversations/:id/messages/:messageId`) cancels delivery.

There is no separate delayed-message HTTP API and no delayed-message UI panel.

### 5.7 Customers

Customer stores end-user profiles and links them to platform identities, conversations, teams, and tags.

Capabilities:

- Cross-platform identity by `(platform, platformUserId)`.
- Customer profile storage: display name, avatar, email, phone, metadata.
- Agent-set custom display name (`customName`).
- Customer detail with conversations.
- Customer tag list and replace.
- Source team tracking; non-admins see customers whose source team is one of their teams, or that have no source team.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/customers` | List visible customers |
| GET | `/api/customers/:customerId` | Detail |
| PATCH | `/api/customers/:customerId` | Set custom name |
| GET/PUT | `/api/customers/:customerId/tags` | Get/replace customer tags |
| GET | `/api/customers/tags/available` | Available tags with customer and conversation counts |

### 5.8 Tags

Tags classify customers; conversations inherit tags through their customer, and bulk conversation actions can add or remove tags.

Capabilities:

- Tag create, update, soft delete.
- New tags are global (null `team_id`).
- Hex color normalization.
- Usage statistics.
- Tag customer and conversation listings, filtered by the caller's team scope.
- Activity logging for create, update and delete (restorable).

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/tags` | Create |
| PUT/DELETE | `/api/tags/:id` | Update/delete |
| GET | `/api/tags/:id/stats` | Usage stats |
| GET | `/api/tags/:id/customers` | Tagged customers |
| GET | `/api/tags/:id/conversations` | Tagged conversations |

The tag list is `GET /api/customers/tags/available` (section 5.7). See `docs/reference/api/TAG_API_REFERENCE.md`.

### 5.9 Auto-Reply

Auto-Reply evaluates inbound LINE messages and follow events against rules, schedules, and actions.

Capabilities:

- Rule CRUD (admin).
- Trigger types: `welcome`, `keyword`, `off_hours`, `fallback`.
- Condition types `exact`, `contains`, `regex`, `message_type`, with any/all matching and case sensitivity.
- Action chains: text, image, Flex Message.
- Priority and enabled/disabled state.
- Team-scoped and global rules.
- Business schedule upsert by team (admin).
- Trigger logs and daily statistics.
- KV rule/schedule cache invalidation.
- Evaluation on LINE message events.
- Welcome rule evaluation on LINE follow events.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET/POST | `/api/auto-reply/rules` | List/create rules |
| PUT/DELETE | `/api/auto-reply/rules/:id` | Update/delete rules |
| GET/POST | `/api/auto-reply/schedules` | Get/upsert schedules |
| GET | `/api/auto-reply/logs` | Trigger logs |
| GET | `/api/auto-reply/stats` | Daily statistics |

The `/auto-reply` view includes rule, schedule (`ScheduleGrid`) and log (`LogTable`) tabs.

### 5.10 Customer Conversations

Customer Conversations is the agent-facing message path for customer chats, backed by Durable Objects.

Capabilities:

- List and send messages for a customer conversation through `CustomerMessageDO`.
- LINE reply-window check: whether a reply can still use the free LINE Reply API, and until when.
- WebSocket for customer conversation updates.
- JWT (header or cookie token) plus conversation visibility checks.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET/POST | `/api/customer-conversations/:id/messages` | List/send messages |
| GET | `/api/customer-conversations/:id/reply-window` | LINE reply-window status |
| GET | `/api/customer-ws` | Customer conversation WebSocket |

### 5.11 File Management

File Management stores, retrieves, and manages uploaded files using R2.

Capabilities:

- Multipart upload.
- R2 storage.
- File metadata persistence.
- Signed (HMAC) public/download URLs.
- LINE message content proxy, served from R2 when already stored.
- Delete, limited by `canDeleteFile`.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/files/upload` | Upload |
| DELETE | `/api/files/:fileId` | Delete |
| GET | `/api/files/public/*` | Signed download by R2 key |
| GET | `/api/files/download/:attachmentId` | Signed download by attachment ID |
| GET | `/api/files/line-proxy/:lineMessageId` | LINE message content proxy |

### 5.12 Integrations

Integrations manage external messaging channels and webhook credentials.

Capabilities:

- Channel CRUD (admin). The channel contract allows `line`, `facebook`, `whatsapp`, and `shopee`.
- Credential encryption.
- Channel health check.
- Channel verification against the platform.
- Channel statistics.
- Webhook signature validation for LINE, Facebook Messenger, and Shopee.
- Shopee shop authorization through OAuth.
- Per-team channel visibility.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET/POST | `/api/channels` | List/create channels |
| PUT/DELETE | `/api/channels/:id` | Update/delete |
| GET | `/api/channels/:id/stats` | Stats |
| GET | `/api/channels/:id/health` | Health |
| POST | `/api/channels/:id/verify` | Verify |
| GET | `/api/integrations/shopee/authorize-url` | Shopee authorization URL |
| GET | `/api/integrations/shopee/oauth/callback` | Shopee OAuth callback |
| GET/POST | `/api/webhook` | LINE webhook (GET returns a readiness message) |
| POST | `/api/webhook/shopee` | Shopee push events |
| GET/POST | `/api/webhooks/facebook` | Facebook subscription verification/events |

### 5.13 LIFF

LIFF supports LINE QR team binding and customer onboarding.

Capabilities:

- LIFF config endpoint.
- Team lookup for LIFF UI.
- Customer-team assignment.
- Welcome message flow.
- Scan tracking and QR attribution.
- Reassignment/transfer when customer scans a new team QR.
- WebSocket broadcast for team assignment/transfer.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/liff/config` | LIFF config |
| GET | `/api/liff/teams/:teamId` | Team lookup |
| POST | `/api/liff/assign-team` | Bind customer to team |
| POST | `/api/liff/welcome` | Welcome + broadcast |

### 5.14 WebSocket

WebSocket is the realtime transport for support users.

Capabilities:

- HTTP upgrade for WebSocket connection, authenticated by the access cookie and an Origin check.
- Conversation room membership (`ConversationRoom`, with `conversationId`) or per-user connection (`UserConnection`, without it).
- Per-user and global connection limits.
- Enable/disable switch and rollout configuration (migration config).
- Health, readiness and liveness probes.
- Admin metrics, metrics history, and per-Durable-Object health detail.
- Team presence.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/websocket/connect` | WebSocket upgrade |
| GET | `/api/websocket/health` | Health |
| GET | `/api/websocket/readiness` | Readiness probe |
| GET | `/api/websocket/liveness` | Liveness probe |
| GET | `/api/websocket/migration-status` | Rollout configuration |
| POST | `/api/websocket/migration-config` | Update rollout configuration (admin) |
| GET | `/api/websocket/metrics` | Connection and lock metrics (admin) |
| GET | `/api/websocket/metrics/history` | Metrics history (admin) |
| GET | `/api/websocket/health-detail` | Durable Object health detail (admin) |
| GET | `/api/team/presence` | Team member presence |

Durable Objects:

- `UserConnection`
- `ConversationRoom`
- `MessageBroadcaster`

### 5.15 Notifications

Notifications deliver system and workflow events to users.

Capabilities:

- Notification list, scoped to the current user.
- Mark read and mark all read.
- Delete notification.
- Stats and unread count.
- Recent notifications.
- Per-user notification settings.
- Notification types are defined by `NotificationType` in `shared/api-contracts/notifications.ts`.
- WebSocket delivery.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/notifications` | List |
| PUT | `/api/notifications/:id/read` | Mark read |
| PUT | `/api/notifications/mark-all-read` | Mark all read |
| DELETE | `/api/notifications/:id` | Delete |
| GET | `/api/notifications/stats` | Stats |
| GET | `/api/notifications/unread-count` | Unread count |
| GET | `/api/notifications/recent` | Recent |
| GET/PUT | `/api/notifications/settings` | Notification settings |

### 5.16 Reports

Reports generate persistent report artifacts.

Capabilities:

- Report generation; types and formats are declared by `ReportType` and `ReportFormat` in `shared/api-contracts/reports.ts`.
- Report library, detail, and download.
- Batch operations.
- Report statistics.
- UI: report dashboard, templates, generator, viewer.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/reports` | Generate |
| GET | `/api/reports` | List |
| GET | `/api/reports/:id` | Detail |
| GET | `/api/reports/:id/download` | Download |
| DELETE | `/api/reports/:id` | Delete |
| GET | `/api/reports/stats` | Stats |
| POST | `/api/reports/batch` | Batch |

Current caveat:

- The `/reports/*` pages are not marked admin-only in the router, but the `agent` role has no `report` permission, so in practice only admins can use the report API.

### 5.17 Activities

Activities are audit logs for system actions.

Capabilities:

- Activity list with filters.
- Admin overview.
- Restore of reversible actions (admin).
- Role visibility: admin sees all, agent sees own.
- Fail-open activity writing so main operations are not blocked by log failure.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/activities` | List/filter/paginate |
| GET | `/api/activities/overview` | Overview |
| POST | `/api/activities/:id/restore` | Restore a reversible action |

Current caveat:

- `ActivityLog.vue` calls `activitiesApi.export()`, which requests `/api/activities/export`, but no such backend route is registered. Treat activity export as a known gap until backend route support is added or frontend is changed.

### 5.18 Monitoring

Monitoring provides operational health and metrics.

Capabilities:

- Public health checks (`/api/system/health` includes a D1 `SELECT 1`).
- Authenticated full system health.
- In-process circuit breaker state.
- API monitor (admin): infrastructure probes, channel checks, per-endpoint metrics; UI `/monitoring/api`.
- WebSocket monitoring (admin): UI `/monitoring/websocket`, backed by the WebSocket metrics routes (section 5.14).
- Environment variable configuration check (admin).

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/system/health` | Public health |
| GET | `/api/health/health` | Basic public health |
| GET | `/api/health/system` | Full system health |
| GET | `/api/monitoring/health` | Circuit breaker state |
| GET | `/api/system/api-status` | API monitor data (admin) |
| GET | `/api/system/config-check` | Configuration check (admin) |

### 5.19 Queue

Queue handles asynchronous inbound LINE processing.

Capabilities:

- Cloudflare Queue `line-message-queue` carries inbound LINE webhook events to the queue consumer.
- Fast webhook response before slower processing completes.
- Failed messages go to the dead-letter queue `line-message-dlq`.

There is no queue HTTP API.

### 5.20 System

System provides settings, statistics, and integration status.

Capabilities:

- System settings read (all users) and update (admin), including the recall window.
- Integration credential status as used by the server, without secrets (admin).
- System statistics: messages, customers, conversations, online agents.
- Settings UI: general settings, advanced settings, system health.

Primary API surface:

| Method | Path | Purpose |
|---|---|---|
| GET/PUT | `/api/system/settings` | Settings |
| GET | `/api/system/integrations/runtime-status` | Integration status (admin) |
| GET | `/api/system/stats` | Stats |

Features with their own pages but no section above (dashboard, broadcasts, admin one-off migrations) are listed in `docs/reference/api/ROUTE_TABLE.md` §12, §15 and §23.

## 6. Cross-Cutting Rules

### Permissions

- Most API routes require JWT, sent as the `mcis_access` HttpOnly cookie.
- Admin bypasses team-level restrictions.
- Agents are constrained by `allowedTeamIds` and `teamRoles`.
- Lead/supervisor permissions are evaluated within a specific team.
- Team-scoped resources must validate team membership.

### Data Lifecycle

- Soft deletion is used for teams, tags, and auto-reply rules. Deleting a member marks the account deleted, deactivates it and removes its team memberships; it can be restored from the activity log for 30 days, then the nightly cron erases it (`purgeDeletedMembers`). Message recall marks the message `isRecalled` instead of deleting it. Conversations and customers have no delete endpoint.
- Activity logs are kept; reversible actions can be restored from them.
- Message export and report export are separate features.

### Realtime Delivery

- v4 uses WebSocket only; SSE is removed.
- Durable Objects coordinate user connections, conversation rooms, broadcasting, customer conversation and message flows, latest-message cache, recall-window delivery, distributed locks, and rate limiting.

### Exports

Export-like functions exist in several places and must not be conflated:

| Feature | Entry | Current State |
|---|---|---|
| Conversation/message export | `/data/export`, conversation export dialog, `/api/messages/export` | Implemented; JSON/CSV/TXT backend, PDF frontend |
| Reports download | `/api/reports/:id/download`, `/api/reports/batch` | Report-module feature |
| Activity export | Frontend calls `/api/activities/export` | Backend route gap |
| Data backup | `/data/backup`, `/api/data/backup/download` | Full D1 backup file, admin only |

## 7. Known Gaps And Required Follow-Up

These are part of the canonical truth source until fixed:

1. Activity export: `ActivityLog.vue` calls `/api/activities/export`, but the backend does not register that route (section 5.17).
2. The `/api/conversations/:id/messages*` route family overlaps `/api/customer-conversations/:id/messages`; four of its routes have no frontend caller (`ROUTE_TABLE.md` §25.4).

## 8. Maintenance Rules For This Spec

When adding or changing a feature:

1. Update this file in the same PR.
2. Update the matching `docs/modules/*.md` manual.
3. If a route changes, update this file and route-facing API reference docs.
4. If the feature has a UI entry, update the UI route table.
5. If implementation and docs disagree, this file must name the disagreement explicitly until fixed.
6. Do not describe planned work as implemented. Use "planned", "stubbed", or "known gap".

