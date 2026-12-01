# Team Management System

This document details the enterprise team management system, including the dual role architecture, multi-team support, and dynamic sorting capabilities.

## Dual Role Architecture

The system uses a **dual role architecture** separating system-level and team-level permissions:

```
┌─────────────────────────────────────────────────────────────────┐
│ DUAL ROLE ARCHITECTURE │
├─────────────────────────────────────────────────────────────────┤
│ │
│  ┌─────────────────────┐ ┌─────────────────────────────────┐ │
│  │ SYSTEM ROLES │    │ TEAM ROLES │ │
│  │ (Global Access) │    │ (Team-Scoped) │ │
│  ├─────────────────────┤ ├─────────────────────────────────┤ │
│  │ │    │ │ │
│  │  ┌───────────────┐  │ │  ┌───────────────────────────┐  │ │
│  │  │ ADMIN │  │ │  │ SUPERVISOR │  │ │
│  │  │ (Full Access) │  │ │  │  • Update team settings │  │ │
│  │  └───────┬───────┘  │ │  │                    │  │ │
│  │ │          │ │  │  • All Lead permissions │  │ │
│  │ ▼          │ │  └─────────────┬─────────────┘  │ │
│  │  ┌───────────────┐  │ │                │ │ │
│  │  │ AGENT │  │ │                ▼ │ │
│  │  │ (Team-Scoped) │  │ │  ┌───────────────────────────┐  │ │
│  │  └───────────────┘  │ │  │ LEAD │  │ │
│  │ │    │  │  • Add/remove members │  │ │
│  └─────────────────────┘ │  │  • Update member roles │  │ │
│ │  │  • All Member permissions │  │ │
│ │  └─────────────┬─────────────┘  │ │
│ │                │ │ │
│ │                ▼ │ │
│ │  ┌───────────────────────────┐  │ │
│ │  │ MEMBER │  │ │
│ │  │  • View team info │  │ │
│ │  │  • View member list │  │ │
│ │  │  • View team statistics │  │ │
│ │  └───────────────────────────┘  │ │
│ │                                 │ │
│ └─────────────────────────────────┘ │
│ │
│  Note: Admin users bypass all team role checks │
│ │
└─────────────────────────────────────────────────────────────────┘
```

### System Roles (Global)

| Role | Permissions |
|------|-------------|
| **Admin** | Full system access, bypasses all team role checks |
| **Agent** | Team-scoped access, requires team role for team operations |

### Team Roles (Per-Team)

| Role | Level | Permissions |
|------|-------|-------------|
| **Member** | 1 | View team, members, QR stats |
| **Lead** | 2 | + Add/update/remove members |
| **Supervisor** | 3 | + Update team settings |

Levels and operation names live in `TEAM_ROLE_HIERARCHY` / `TEAM_PERMISSIONS` (`src/utils/auth.ts`). Which HTTP routes use which role is listed under "API Endpoints with Team Role Protection" below.

## Multi-Team Support

Agents can belong to **multiple teams** with different roles in each team.

### JWT Caching

JWT tokens cache team membership so route guards need no extra query (`JWTPayload` in `src/types/index.ts`). `POST /api/auth/refresh` re-reads `agent_teams` and re-encodes these fields, so team changes take effect on the next refresh:

```typescript
// JWT Payload Structure (relevant fields)
{
  userId: "agent-id",
  role: "agent",            // 'admin' | 'agent'
  primaryTeamId: 1,
  allowedTeamIds: [1, 2, 3],
  teamRoles: {
    1: "supervisor",
    2: "lead",
    3: "member"
  }
}
```

### Key Functions

```typescript
// Backend (src/utils/auth.ts)
hasTeamRole(user, teamId, requiredRole)  // Check role hierarchy (admin always true)
canPerformTeamOperation(user, teamId, operation)  // operation: keyof TEAM_PERMISSIONS

// Frontend (stores/auth.ts)
authStore.canAccessTeam(teamId) // Check team membership
authStore.getTeamRole(teamId) // Get role in team
authStore.switchTeam(teamId) // Switch active team context
```

### Team-Scoped WebSocket Broadcasts

Security enhancement ensuring agents only receive data from their teams:

```
┌─────────────────────────────────────────────────────────────────┐
│ TEAM-SCOPED WEBSOCKET BROADCAST │
├─────────────────────────────────────────────────────────────────┤
│ │
│  Event: conversation_assigned │
│ │
│  ┌─────────────────┐ │
│  │ MessageBroadcast│─────────┬──────────────────────────────────│
│  │ Durable Object│ │                                  │
│  └─────────────────┘ │                                  │
│ ▼                                  │
│ ┌─────────────────┐ │
│ │ /broadcast-to-  │ │
│ │ teams-and-admins│ │
│ └────────┬────────┘ │
│ │                                   │
│ ┌────────────────┼────────────────┐ │
│ ▼                ▼ ▼                  │
│ ┌────────────┐ ┌────────────┐ ┌────────────┐ │
│ │   Admin │   │  Team A │   │  Team B │            │
│ │  Agents │   │  Agents │   │  Agents │            │
│ │  (ALL) │   │  (Team A)  │ │  (Team B)  │ │
│ └────────────┘ └────────────┘ └────────────┘ │
│ │
│ Receives all Receives only Does NOT receive │
│ events Team A events Team A events │
│ │
└─────────────────────────────────────────────────────────────────┘
```

## Dynamic Sorting System

The team management UI features a flexible sorting system with both field-based and custom ordering.

### Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│ SORTING SYSTEM ARCHITECTURE │
├─────────────────────────────────────────────────────────────────┤
│ │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │ frontend/src/composables/useListSorting.ts ││
│  │ (Core Sorting Logic) ││
│  ├─────────────────────────────────────────────────────────────┤│
│  │ ││
│  │  useListSorting<T>()        useSortMode() ││
│  │  ├─ sortState {field,order} ├─ sortMode: 'auto'|'custom'││
│  │  ├─ setSortField()          ├─ customOrder: string[] ││
│  │  ├─ toggleSortOrder()       ├─ updateCustomOrder() ││
│  │  ├─ resetSort()             ├─ clearCustomOrder() ││
│  │  └─ sortFn(items, getter)   └─ applyCustomOrder() ││
│  │ ││
│  │  Pre-configured Hooks: ││
│  │  ├─ useMemberListSorting() / useMemberSortMode() ││
│  │  └─ useTeamListSorting() / useTeamSortMode() ││
│  │ ││
│  └─────────────────────────────────────────────────────────────┘│
│ │                                  │
│ ▼                                  │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │ UI Components ││
│  ├─────────────────────────────────────────────────────────────┤│
│  │ ││
│  │  SortDropdown.vue ││
│  │  ├─ Field selection dropdown ││
│  │  ├─ Order toggle (↑/↓) within options ││
│  │  ├─ Reset button when in custom mode ││
│  │  └─ Visual indicator for custom mode ││
│  │ ││
│  │  Drag-and-Drop (vue-draggable-plus) ││
│  │  ├─ Entire card is draggable ││
│  │  ├─ Auto-switches to custom mode on drag ││
│  │  └─ Persists order to localStorage ││
│  │ ││
│  └─────────────────────────────────────────────────────────────┘│
│ │                                  │
│ ▼                                  │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │ localStorage ││
│  ├─────────────────────────────────────────────────────────────┤│
│  │ ││
│  │  team-management-member-sort       {field, order} ││
│  │  team-management-member-sort-mode  mode + custom order ││
│  │  team-management-team-sort         {field, order} ││
│  │  team-management-team-sort-mode    mode + custom order ││
│  │ ││
│  └─────────────────────────────────────────────────────────────┘│
│ │
└─────────────────────────────────────────────────────────────────┘
```

### Sort Fields

Default for both lists: `createdAt` descending.

**Member List** (`useMemberListSorting`):
| Field | Label |
|-------|-------|
| `createdAt` | 建立時間 |
| `name` | 名稱 |
| `email` | Email |
| `role` | 角色 |
| `isActive` | 狀態 |

**Team List** (`useTeamListSorting`):
| Field | Label |
|-------|-------|
| `createdAt` | 建立時間 |
| `name` | 名稱 |
| `memberCount` | 成員數 |
| `isActive` | 狀態 |

### Usage

The hooks are wired up in `frontend/src/composables/team-management/useTeamManagementController.ts` and consumed by `MemberListSection.vue` / `TeamListSection.vue` (`SortDropdown` + `VueDraggable` from `vue-draggable-plus`).

## Member Deletion

`DELETE /api/teams/members/:memberId` (and `bulk-delete`) **hard-deletes** the agent via `MemberService.hardDeleteMember()` (`src/modules/teams/services/member-service.ts`), after cleaning up foreign key references. Main steps (the method's doc comment lists all of them, including reports, channel integrations and customer feedback):

```
┌─────────────────────────────────────────────────────────────────┐
│ MEMBER DELETION CLEANUP │
├─────────────────────────────────────────────────────────────────┤
│ │
│  DELETE member ──────────────────────────────────────────────── │
│ │                                                       │
│ ├─── notifications ──────────► DELETE all │
│ │                                                       │
│ ├─── messageRecallLogs ──────► SET userId='deleted-user'│
│ │                                                       │
│ ├─── fileAttachments ────────► SET uploadedBy=null │
│ │                                                       │
│ ├─── tags ───────────────────► SET createdBy='deleted-user'│
│ │                                                       │
│ ├─── customerTags ───────────► SET assignedBy='deleted-user'│
│ │                                                       │
│ ├─── conversationTags ───────► SET assignedBy='deleted-user'│
│ │                                                       │
│ ├─── conversationTransfers ──► SET transferredBy='deleted-user'│
│ │                                                       │
│ ├─── activities ─────────────► SET userId='deleted-user'│
│ │                                                       │
│ └─── agent_teams ────────────► cascade on agent delete │
│ │
└─────────────────────────────────────────────────────────────────┘
```

## API Endpoints with Team Role Protection

`requireTeamRole()` (admin bypasses); see `docs/reference/api/ROUTE_TABLE.md` §3 for every teams route.

### Protected by `lead` role:
- `POST /api/teams/:id/members/batch` - Add members
- `POST /api/teams/:id/members/bulk-remove` - Remove members
- `DELETE /api/teams/agent-teams/:agentId/leave/:teamId` - Remove from team (handler also checks rank)
- `PUT /api/teams/agent-teams/:agentId/role/:teamId` - Change team role (only for members ranked below the caller)
- `PUT /api/teams/agent-teams/:agentId/primary/:teamId` - Change primary team

### Protected by `supervisor` role:
- `PUT /api/teams/:id` - Update team settings

Creating / deleting teams, generating the LIFF QR code (`POST /api/teams/:id/qr-code/liff`) and all `/api/teams/members*` account management are admin-only.

## Key Files

| File | Purpose |
|------|---------|
| `src/middleware/auth.ts` | `requireTeamRole()`, `requireTeamAccess()`, `requireTeamPermission()` middleware |
| `src/utils/auth.ts` | `TEAM_ROLE_HIERARCHY`, `TEAM_PERMISSIONS`, helper functions |
| `src/modules/teams/services/member-service.ts` | Member CRUD with FK cleanup |
| `frontend/src/composables/useListSorting.ts` | Sorting and custom-order composables |
| `frontend/src/components/ui/SortDropdown.vue` | Sort field/order selector UI |
| `frontend/src/components/team/MemberListSection.vue` | Member list with sorting |
| `frontend/src/components/team/TeamListSection.vue` | Team list with sorting |

---

**Navigation:** [Back to INDEX](INDEX.md) | [Back to CLAUDE.md](../../CLAUDE.md)
