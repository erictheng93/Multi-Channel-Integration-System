# CLAUDE.md

This file provides guidance to Claude Code when working with this repository.

## Project Overview

Multi-Channel Customer Support System (LINE OA + Facebook Messenger) built with **Cloudflare Workers (Hono) + Vue 3 (Composition API) + TypeScript strict mode**. Real-time via WebSocket Durable Objects. Database: D1 + Drizzle ORM. Storage: R2. Cache: KV. Queue: Cloudflare Queues.

## Architecture

```
Backend:  src/index.ts → Hono routes → src/modules/{auth,conversations,messaging,teams,tags,websocket,customer,system}/
Frontend: frontend/src/main.ts → Vue 3 + Pinia stores + Vue Router
```

- **Backend modules**: `src/modules/<domain>/handlers/` (routes) + `services/` (logic) + `types/`
- **9 Durable Objects** (binding names per `wrangler.toml`):
  - In `src/durable-objects/`: `ConversationRoom`, `UserConnection`, `MessageBroadcaster`, `LatestMessageCacheCoordinator`, `CustomerConversationDO`, `CustomerMessageDO`, `RateLimiterDO`
  - Aliased: `DelayedMessageBuffer` → exports `DelayedMessageScheduler` from `durable-objects/DelayedMessageScheduler.ts` (recall-window timer with deliver-by-ref + v2 scheduling; see the `DelayedMessageScheduler as DelayedMessageBuffer` export in `src/index.ts`)
  - Outside DO folder: `LockCoordinator` lives in `src/services/distributed-lock-service.ts`
- **Frontend stores**: `frontend/src/stores/` (Pinia)
- **Frontend services**: `frontend/src/services/` (WebSocket client)
- **Schema**: `src/db/schema.ts`
- **Auth middleware**: `src/middleware/auth.ts` (JWT + team role enforcement)
- **CORS**: `src/config/cors.ts` (single source of truth)

## Development Commands

> **REMOTE-FIRST, with a LOCAL D1 MIRROR.** Default dev connects to production D1, KV, R2, Durable Objects. A **local D1 mirror** also exists and must be kept **1:1 with remote DATA** via `bun run db:sync:local`. Scope of local mirroring is **D1 only** — KV, R2, and Durable Objects remain remote-only (no local copies).

### Backend (root)
```bash
bun run dev # Wrangler dev with REMOTE bindings (default)
bun run dev:local # Wrangler dev with LOCAL bindings (uses the local D1 mirror)
bun run db:sync:local # Pull REMOTE D1 -> LOCAL miniflare D1 (1:1 data mirror; remote read-only)
bun run build # TypeScript compilation check
bun run deploy # Deploy to production
bun run db:migrate # Apply migrations to REMOTE D1
bun run db:doc:schema # Regenerate docs/architecture/SCHEMA.md — REQUIRED after db:migrate
bun run db:generate # Generate Drizzle migrations
bun run db:studio # Open Drizzle Studio for REMOTE DB
bun run health:check:all # Check system + WebSocket health
```

### Frontend (frontend/)
```bash
bun run dev # Vite dev server (port 5173)
bun run build # Production build
bun run test # Run all Vitest tests
bun run test:coverage # Coverage report
bun run lint # ESLint with auto-fix
bun run type-check # Vue TypeScript checking
```

## Package Manager

**Bun only.** `bun install`, `bun run <script>`, `bunx <pkg>`. Lock file: `bun.lock` (never `package-lock.json`).

## Important File Locations

| Category | Path |
|----------|------|
| Worker entry | `src/index.ts` |
| DB schema | `src/db/schema.ts` |
| Auth middleware | `src/middleware/auth.ts` |
| CORS config | `src/config/cors.ts` |
| Runtime config (BE) | `src/config/runtime.ts` |
| Runtime config (FE) | `frontend/src/config/runtime.ts` |
| Worker bindings | `wrangler.toml` |
| FE env vars | `frontend/.env.development`, `.env.production` |
| BE env vars | `.dev.vars` |
| Constants | `src/constants/` (durable-objects.ts, limits.ts) |
| Env type defs | `frontend/src/vite-env.d.ts` |

## Environment Configuration

**Pattern:** env vars → runtime config → business logic (3-layer)

```typescript
import { getBackendUrl, getWebSocketUrl } from '@/config/runtime';
// Never hardcode URLs — always use runtime config functions
```

See `docs/claude/ENVIRONMENT_CONFIG.md` for details.

## UI/UX Design System

**All frontend design work MUST follow the "Apple-Native Soft Minimalism" design system** documented in `docs/UIUX-Design-System.md`. Key rules:

- Bento Grid modular card layout, page padding 20px, card gap 16px
- Cards: white + large rounded corners (rounded-2xl~3xl) + soft shadow `shadow-[0_4px_16px_rgb(0,0,0,0.06)]`
- No hard 1px borders — use shadow + background color difference
- Buttons/tags: capsule shape (rounded-full)
- Page background: `#F2F2F7` (iOS system gray), cards: `#FFFFFF`
- Text: never pure black — primary `#1C1C1E`, secondary `#58585D` (`--ui-muted`)
- Accent colors: Blue `#0066CC` (`--ui-accent`), Green `#34C759`, Orange `#FF9500`, Red `#FF3B30` — green/orange are fills; text uses the darker `--ui-*-ink` tokens
- **WCAG 2.2 AA is mandatory**: text ≥ 4.5:1. iOS `#8E8E93` / `#007AFF` fail as text on white, so text colours come only from the `--ui-*` tokens in `frontend/src/style.css`; verify pages with axe-core (0 violations)
- Pastel accents for tags/categories (low saturation, high brightness)
- Navigation bars: frosted glass `bg-white/80 backdrop-blur-xl`
- Icons: SF Symbols / Lucide Icons (outline/filled toggle)
- Animations: 200-350ms, ease-out, smooth and non-intrusive

**Before outputting any UI, run through the design checklist in Section 15 of the design doc.**

### Button System (Canonical Source)

The global button system lives **only** in `frontend/src/style.css` (Apple-native: flat iOS system colors, no glow shadows, no layout-shifting hovers, `rounded-xl` 12px radius).

**NEVER redefine these classes in component `<style>` blocks:**
`.btn`, `.btn-primary`, `.btn-secondary`, `.btn-danger`, `.btn-success`, `.btn-warning`, `.btn-ghost`, `.btn-sm`, `.btn-lg`

Component-level redefinitions cause a "flash of wrong styles" (scoped loads first, global loads second, they conflict). A lint guard (`bun run lint:scoped-btn`) enforces this — it runs automatically in the PostToolUse health-check hook and in `scripts/check.sh`.

**Allowed:** contextual descendants (`.modal-footer .btn { margin: 0 }`), compound selectors (`.btn.is-loading`), and `@media` responsive/accessibility overrides.

## Development Rules

### Route Registration Order ( Critical)

In Hono, route registration order = routing priority. Routes registered later **cannot override** earlier catch-all routes.

**Priority Levels in `src/index.ts`:**
1. **P1 (HIGHEST)**: Public endpoints — register BEFORE unified route system
2. **P2**: Explicit auth endpoints (with jwtAuth middleware)
3. **P3**: Unified route system (RouteRegistry batch registration)
4. **P4**: Fine-grained individual routes

```typescript
// BAD: Register after unified route system — will be intercepted
routeGroups.forEach(group => routeRegistry.registerGroup(group));
app.route('/api/myendpoint', myHandler); // TOO LATE

// GOOD: Pre-register BEFORE unified route system
app.route('/api/myendpoint', myHandler); // PRIORITY
routeGroups.forEach(group => routeRegistry.registerGroup(group));
```

See `docs/claude/ROUTE_REGISTRATION.md` for full guide.

### Auto Health Check (PostToolUse Hook)

A PostToolUse hook runs TypeScript type-check + ESLint after every Edit/Write on `.ts`/`.vue` files.

- **Backend file** (`src/`): runs `tsc --noEmit`
- **Frontend file** (`frontend/`): runs `vue-tsc --noEmit` + `eslint --fix`
- Skips non-TS/Vue files, test files, and generated files

**When health check reports errors: FIX THEM IMMEDIATELY without asking the user.** Read the error output, identify the root cause, and apply the fix. Do not ask for permission — just fix it.

```bash
bash scripts/check.sh # Full check (backend + frontend)
bash scripts/check.sh backend # Backend only
bash scripts/check.sh frontend # Frontend only
```

Config: `.claude/hooks/health-check.sh`, `.claude/settings.local.json`

### Git Hooks — Two-Stage Pipeline (pre-commit / pre-push)

The repo splits safety checks into a **fast pre-commit** and a **full pre-push** so that atomic commits don't repeatedly pay for full-project type-check.

**`.husky/pre-commit`** (~20s, parallel) — fail-fast structural guards that MUST block a bad commit:
- `check-import-paths.ts` (no deep relative imports)
- `check:routes:ci` (Hono route conflict detector)
- `check:sql-raw:ci` (SQL injection regression guard)
- `gitleaks git --pre-commit --staged` (secret scan; rules in `.gitleaks.toml`, which adds a `hardcoded-password` rule because the default entropy-gated rules missed the 2025-08 admin password leak). Requires `gitleaks` on PATH (`winget install Gitleaks.Gitleaks`) — the hook fails closed without it.

- `lint:breakpoints` (every `@media` width must be on the scale in `frontend/src/config/breakpoints.ts`; also a CI step)
- `lint:scoped-btn` (global `.btn` system guard; also a CI step)
- `lint:page-roots` (a routed page root with `max-width` + auto margins needs `width: 100%`; also a CI step)

All seven run concurrently via background jobs (`&` + `wait`). Type-check and ESLint are intentionally NOT here — they live in pre-push.

**`.husky/pre-push`** (~105s warm, ~340s cold) — full correctness gate, parallel:
- `bunx tsc --noEmit` (backend, TypeScript 7, incremental via `tsBuildInfoFile`)
- `cd frontend && bunx vue-tsc --noEmit` (frontend SFCs, incremental)
- `cd frontend && bunx eslint . --cache` (ESLint with content-strategy cache)
- `bun run type-check:scripts` (`tsc -p tsconfig.scripts.json`: `scripts/`, `database/` with Bun types; also a CI step)
- `bun run lint:scripts` (ESLint over `scripts/`, `database/` via `frontend/eslint.scripts.config.js`, `--max-warnings 0`; also a CI step)

Caches live in `node_modules/.cache/` (already gitignored). First push after `bun install` is cold; subsequent pushes hit the incremental cache and run ~3× faster.

**Docs-only fast path**: pre-push diffs the pushed range and skips all checks when every changed file is documentation. The allowlist is `docs/**`, `*.md`, `*.txt`, `LICENSE` — and anything under `src/`, `shared/`, or `frontend/` forces the full run **even if it is a `.md`**, so a doc sitting next to code is never the reason a check is skipped (any non-documentation file, e.g. a `.ts` under `scripts/`, also forces it). This is safe because the checks cover exactly `src/** + shared/**` (tsc, per the root `tsconfig.json` include) and `frontend/**` (vue-tsc + eslint), and `scripts/** + database/**` (tsc + eslint); nothing on the allowlist can change their result. Anything ambiguous — an unresolvable push range, an empty diff, a new remote branch whose base can't be determined — runs the full suite. Force it yourself with `FULL_CHECK=1 git push`.

**Why this design**:
- Atomic commits stay cheap (20s × N) instead of paying full check on each commit (80-200s × N).
- Documentation pushes cost ~0s instead of 100-600s, which keeps doc updates from being batched or skipped.
- PostToolUse health-check hook already catches most type errors during the edit cycle, so a pre-commit type-check would be redundant.
- pre-push is the last line of defence before code leaves the machine; CI is the absolute final gate.

**Bypass** (NOT recommended): `git commit --no-verify` / `git push --no-verify`.

### Responsive Breakpoints

One scale, defined once in `frontend/src/config/breakpoints.ts`: **480 / 640 / 768 / 1024 / 1280** (Tailwind defaults plus `xs`).
Desktop-first: phone is `max-width: 768px`, tablet is 769-1024px. CSS cannot read the constants, so
`bun run lint:breakpoints` (pre-commit + CI) rejects any `@media` width off the scale (`N` or `N+1`). Pair every
`100vh` height with a `100dvh` twin, and use `env(safe-area-inset-*)` for anything pinned to a screen edge.

### Code Style
- **TypeScript strict mode** — all code must be type-safe
- **No `any` types** except in test files
- **Vue 3 Composition API** preferred over Options API
- **ESLint + Prettier** for formatting

### Type-Check Toolchain (NEVER mix up `tsc` and `vue-tsc`)

| Subproject | Correct tool | Reason |
|------------|--------------|--------|
| Backend (`src/`, `scripts/`, `database/`) | `tsc --noEmit` = **TypeScript 7** (native) | No `.vue` SFCs |
| Frontend (`frontend/`) | `vue-tsc --noEmit` (via `bun run type-check`) on **TypeScript 6** | Needs Volar to read `<script setup>` named exports |

**Root has two TypeScripts side by side** (Microsoft's documented TS 7 bridge layout, root `package.json` only):

| Package entry | Resolves to | Used by |
|---|---|---|
| `"@typescript/native": "npm:typescript@^7.0.2"` | the `tsc` bin (TS 7.0, ~1 s warm, ~7 s cold) | `bun run build`, `type-check:scripts`, pre-push, CI, health-check hook |
| `"typescript": "npm:@typescript/typescript6@^6.0.2"` | `import ts from 'typescript'` and the `tsc6` bin | `scripts/check-sql-raw.ts` and `scripts/check-type-debt.ts` (they use the compiler AST API, which TS 7.0 does not ship), plus any tool that `require('typescript')` |

- Do **not** set root `typescript` to plain `typescript@7`: TS 7.0 has no programmatic JS API, so the two AST scripts break.
- `frontend/` stays on plain `typescript@6`. vue-tsc and typescript-eslint need the TS 6 API, and typescript-eslint 8.x declares `typescript <6.1.0`.
- Move the frontend (and drop the alias) only when TS 7.1 ships its API **and** both vue-tsc and typescript-eslint support it (typescript-eslint #10940 / #13294).
- To compare against the old compiler, run `bunx tsc6 --noEmit`.

**Rule:** Never run plain `tsc` against `frontend/` — it cannot see named type exports inside `<script setup lang="ts">` blocks (the `*.vue` shim from `vite/client` only declares the default component export). It will produce phantom `TS2614 Module '"*.vue"' has no exported member 'X'` errors that do not exist under `vue-tsc`. Always use `bun run type-check` (or `bunx vue-tsc --noEmit`).

CI (`validate` job: tsc, vue-tsc and eslint as separate steps), pre-commit (`.husky/pre-commit`), and the PostToolUse health-check hook all already route to the correct tool — this rule is for ad-hoc manual invocations.

### Database Operations
- Use **Drizzle ORM** for all DB operations
- **Soft Delete**: use `deletedAt` column instead of hard delete (teams, tags, auto-reply rules, reports, members). Deleted members are erased after 30 days by the nightly cron (`purgeDeletedMembers` in `src/modules/teams/services/member-service.ts`); a new foreign key to `agents` must be cleared in `hardDeleteMember`. Exceptions: customers have no delete path, and message recall sets `isRecalled` rather than `deletedAt`
- **Conversations are NOT soft-deletable** (issue #24) — there is no delete handler, bulk action or UI, so `conversations.deleted_at` is NULL for every row. The column still exists and many queries filter it defensively; do not read that as a working delete path. If conversation deletion is ever wanted, it is a new feature, not a missing filter.
- **Channel Integrations**: JSON columns (`config`, `credentials`, `webhookConfig`, `stats`) — no schema changes for new platforms
- **Credentials**: encrypted via AES-256-GCM in `encryption-service.ts`
- Use **distributed locks** (Durable Objects) for race condition prevention
- Integrate DB writes with **WebSocket event broadcasting**

#### After applying a migration: regenerate the schema doc

`docs/architecture/SCHEMA.md` is **generated from production**, never hand-written. Any time
`bun run db:migrate` changes the live schema, run this and commit the result **in the same commit
as the migration**:

```bash
bun run db:doc:schema        # regenerate from production
bun run db:doc:schema:check  # verify — exits 1 if the committed doc is stale
```

The `schema-doc` CI job runs `db:doc:schema:check` on every push to main, so forgetting turns the
build red. That guard exists because the previous hand-maintained SCHEMA.md drifted 33 migrations
behind and documented columns that had been removed.

Do not edit `docs/architecture/SCHEMA.md` by hand — the next run overwrites it. Ground truth is the
database's own `sqlite_master`, deliberately not `src/db/schema.ts` and not `migrations/`, because
the 2026-06-17 rebuild proved those can disagree with production.

### Durable Object Alarms
Alarms persist and wake the object with no incoming request. Each wake bills a request plus active duration, and `setAlarm` is a storage write. There is no account-level spend cap, so a self-renewing chain multiplied across many objects bills indefinitely.

- No `setInterval` / `setTimeout` loops in a DO. Timers block hibernation (duration keeps billing) and die silently on eviction. Arm an alarm from incoming work instead.
- Each DO has ONE alarm; `setAlarm` overwrites. With several deadlines, compute the earliest from storage and set that (see `src/durable-objects/services/room-storage-service.ts`).
- The constructor runs on every wake, including the alarm's own. It may only re-derive the alarm from pending work saved in storage (and delete it when there is none). Never arm it unconditionally, and a `getAlarm() === null` guard alone is not enough — that is exactly how an idle DO re-arms itself forever.
- In `alarm()`, re-arm only while stored work remains; otherwise return. Short intervals are fine only while draining stored work. Never re-arm without pending work, and never use a "refresh before expiry" chain.
- Failed work: retry with backoff and a maximum attempt count. Never re-arm at or before `Date.now()` for a failure that can persist — that is a hot loop.
- Don't re-arm in `catch`. A throwing `alarm()` is retried by the platform at most 6 times, then dropped; work that must not be lost needs a stored record plus a bounded re-arm.
- Clear any in-memory "alarm already set" cache at the top of `alarm()` — the alarm that fired is consumed.
- When work is cancelled, `deleteAlarm()`.
- Next to every re-arming `setAlarm`, comment the stop condition (count, deadline, or storage flag).
- Tests must cover: idle → no alarm; drained → no alarm; persistent failure → stops after N attempts.
- The commit or PR description says how each alarm chain stops.

### Authentication
- JWT managed in `src/utils/auth.ts`
- Session persistence via KV
- Route protection: `frontend/src/middleware/authGuard.ts`
- **Dual roles**: System (Admin/Agent) + Team (Member→Lead→Supervisor)
- JWT caches `allowedTeamIds[]` and `teamRoles{}` for multi-team support
- **Admin routes**: `meta.requiresAdmin` is enforced in `combinedAuthGuard` (`frontend/src/middleware/authGuard.ts`); the router's 5 s auth cache never admits an admin route (`authCacheCanAdmit`). A non-admin is redirected to `/dashboard`, so do not link agents to admin pages
- **Conversation visibility**: agents see conversations assigned to their teams plus the unassigned shared pool (`src/services/conversation-visibility.ts`); another team's conversation returns 403 on detail and messages. An agent with no teams therefore sees only the pool. Verified against production on 2026-10-12
- **Login form** only requires the fields to be filled; password composition rules belong to create/change-password (`frontend/src/utils/login-validation.ts`)

### Deployment Policy
- **DEPLOY TARGET IS REMOTE PRODUCTION ONLY** — no staging. The local D1 mirror (below) is a dev/inspection convenience, never a deploy target.
- **KV / R2 / Durable Objects remain remote-only** — no local copies. Only D1 has a local mirror.
- DO NOT add `[env.development]` or `[env.staging]` to `wrangler.toml`
- **MANUAL DEPLOY ONLY** — CI auto-deploy is disabled (`deploy-production: if: false` in `.github/workflows/ci-cd.yml`). Push to main runs validate/test/build but never ships.
- Deploy: `bun run deploy` (Worker) / **`bun run deploy:pages` (Frontend — PREFER THIS)**
- **Frontend deploy MUST go through `bun run deploy:pages`** (`scripts/deploy-pages.ts`), never a raw `wrangler pages deploy`. Vite bakes `VITE_*` into the bundle at build time, so a missing `VITE_BACKEND_URL` silently ships a bundle that crashes on load (page stuck at "載入中..."). The script reads the expected URL from `frontend/.env.production`, builds, then **guards**: it refuses to deploy unless that URL is actually baked into `dist/`.
- `frontend/.env.production` is **required for local builds** but is gitignored (local-only). Mirror the Cloudflare Pages dashboard values; template in `frontend/.env.production.example`. Pages dashboard env vars do NOT reach the build — the build runs locally/in CI, not on Cloudflare.

---

- 預設一律使用 remote 資源（D1/KV/R2/DO 都連 production）。
- Always think hard.
- 本地有一份 **D1 鏡像**，必須與 remote 資料保持 1:1：用 `bun run db:sync:local` 同步（remote 唯讀），用 `bun run dev:local` 以本地 D1 啟動。僅限 D1，KV/R2/DO 無本地副本。
- Always check chrome-devtools docs to make sure it is up-to-date when needed for implementing new libraries or frameworks, or adding features using them.
- If you find file content exceeds maximum allowed tokens (25000), please use offset and limit parameters to read specific portions of the file, or use the GrepTool to search for specific content.

<!-- codebase-memory-mcp:start -->
# Codebase Knowledge Graph (codebase-memory-mcp)

This project uses codebase-memory-mcp as the canonical code intelligence graph.

## Priority Order
1. `search_code` — find code patterns and enrich matches with graph context.
2. `get_code_snippet` — read specific function/class source code.
3. `get_architecture` — high-level project summary.
4. `index_status` — check whether the current project index is ready.
5. `detect_changes` — detect code changes and graph-level impact.

Use project name `D-Code-Multi_Channel_Integration_System`
with codebase-memory MCP tools.

## When to fall back to grep/glob
- Searching for string literals, error messages, config values.
- Searching non-code files such as docs, Dockerfiles, shell scripts, and configs.
- When MCP tools return insufficient results.

## Required checks
- Before broad code edits, use codebase-memory search/trace tools to understand the target.
- Before committing, run `detect_changes` to verify the affected scope is expected.
<!-- codebase-memory-mcp:end -->
