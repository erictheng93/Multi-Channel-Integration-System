# Environment Configuration System

本文件採用 **3 層架構模式** 進行環境配置管理，實現生產/開發環境的無縫切換，並消除硬編碼 URL。

## Architecture Pattern: 3-Layer Configuration

```
╔═══════════════════════════════════════════════════════════════╗
║ Layer 3: Business Logic Code ║
║ → Components, Services, Handlers ║
║ → Uses: getBackendUrl(), getWebSocketUrl(), etc. ║
╚═══════════════════════════════════════════════════════════════╝
                        │
                        │ (Imports configuration functions)
                        ▼
╔═══════════════════════════════════════════════════════════════╗
║ Layer 2: Runtime Configuration Layer ║
║ → frontend/src/config/runtime.ts ║
║ → src/config/runtime.ts ║
║ → Functions: getBackendUrl(), getWebSocketUrl() ║
║ getFrontendUrl(), getStoragePublicUrl() ║
║ validateRuntimeConfig(), etc. ║
╚═══════════════════════════════════════════════════════════════╝
                        │
                        │ (Reads from environment variables)
                        ▼
╔═══════════════════════════════════════════════════════════════╗
║ Layer 1: Environment Variables ║
║ → .env.development / .env.production (Frontend) ║
║ → .dev.vars (Backend development) ║
║ → wrangler.toml [vars] (Backend production) ║
║ → Cloudflare Dashboard secrets (Production secrets) ║
╚═══════════════════════════════════════════════════════════════╝
```

## Key Configuration Functions

### Frontend Runtime Configuration (`frontend/src/config/runtime.ts`)

```typescript
import { getBackendUrl, getWebSocketUrl, getApiEndpoint } from '@/config/runtime';

// Get backend API base URL
const apiUrl = getBackendUrl();
// Returns: 'https://your-api-domain.example.com' (production)
// or 'http://localhost:8787' (development)

// Get WebSocket URL (auto protocol conversion)
const wsUrl = getWebSocketUrl();
// Dev server: the current page origin as ws(s):// (Vite proxies /api, including WebSocket, to the Worker)
// Otherwise: VITE_WEBSOCKET_URL if set, else VITE_BACKEND_URL with
// https: → wss: / http: → ws: plus '/ws'
// Returns e.g. 'wss://your-api-domain.example.com/ws' (production)

// Get full API endpoint
const endpoint = getApiEndpoint('/api/conversations');
// Returns: 'https://your-api-domain.example.com/api/conversations'

// Get storage public URL
import { getStoragePublicUrl } from '@/config/runtime';
const storageUrl = getStoragePublicUrl();
// Returns: 'https://your-storage-domain.example.com'

// Validate runtime configuration
import { validateRuntimeConfig } from '@/config/runtime';
validateRuntimeConfig(); // Throws error if config invalid

// Check environment
import { isDevelopment, isProduction } from '@/config/runtime';
if (isDevelopment()) {
  console.log('Running in development mode');
}
```

### Backend Runtime Configuration (`src/config/runtime.ts`)

```typescript
import { getBackendUrl, getFrontendUrl } from './config/runtime';
import type { WorkerEnv } from './types';

// In Hono handler
export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext) {
    // Get configuration from Worker environment
    const backendUrl = getBackendUrl(env);
    const frontendUrl = getFrontendUrl(env);

    // Use in CORS configuration
    const allowedOrigins = [backendUrl, frontendUrl];

    return new Response('OK');
  }
}

// In Hono Context
import { getConfigFromContext } from './config/runtime';

app.get('/api/example', async (c) => {
  const config = getConfigFromContext(c);
  // config contains: env, backendUrl, frontendUrl, websocketUrl,
  // storagePublicUrl, isDevelopment, isProduction

  return c.json({ backendUrl: config.backendUrl });
});
```

## Environment Variables Reference

### Frontend Environment Variables (`.env.development` / `.env.production`)

Read through `frontend/src/config/runtime.ts`; types in `frontend/src/vite-env.d.ts`.

**Core URLs:**
- `VITE_BACKEND_URL` - Backend API base URL (required; `bun run deploy:pages` refuses to deploy unless it is baked into `dist/`)
- `VITE_API_BASE_URL` - API base URL used by some API clients
- `VITE_FRONTEND_URL` - Frontend application URL
- `VITE_WEBSOCKET_URL` - WebSocket server URL (optional, derived from `VITE_BACKEND_URL` if not set)
- `VITE_STORAGE_PUBLIC_URL` - R2 storage public URL
- `VITE_LIFF_ID` - LINE LIFF app ID

**Environment Configuration:**
- `VITE_ENV` - Environment identifier: `development` | `staging` | `production`
- `VITE_DEBUG`, `VITE_DEV_MODE`, `VITE_ENABLE_DEBUG_LOGS` - Debug switches: `true` | `false`

**WebSocket Configuration:**
- `VITE_WEBSOCKET_ENABLED` - Enable WebSocket (default `true`)
- `VITE_WEBSOCKET_AUTO_RECONNECT` - Auto-reconnect (default `true`)
- `VITE_WEBSOCKET_RECONNECT_DELAY` - Reconnect delay in ms (default 5000 dev / 3000 prod)
- `VITE_WEBSOCKET_MAX_RETRIES` - Max reconnect attempts (default 5 dev / 10 prod)
- `VITE_WEBSOCKET_DEBUG` - WebSocket debug logging

**Feature Flags:**
- `VITE_ENABLE_SEARCH_CACHE` (default `true`)
- `VITE_ENABLE_PERFORMANCE_MONITORING` (default `true`)
- `VITE_ENABLE_EXPERIMENTAL_FEATURES` (default `true` in dev only)
- `VITE_ENABLE_ACTIVITY_RESTORE` (default `false`)

See `frontend/.env.example` for the template with descriptions.

### Backend Environment Variables (`.dev.vars` / `wrangler.toml`)

Full type list: `src/types/bindings.ts`.

**`wrangler.toml` `[vars]`:**
- `ENVIRONMENT` - `production`
- `FRONTEND_URL`, `BACKEND_URL`, `STORAGE_PUBLIC_URL` - Public URLs
- `LINE_BOT_ID` - LINE OA Basic ID (QR codes), `LINE_LIFF_ID` - LIFF app ID
- `LOG_LEVEL`

**Secrets (`.dev.vars` locally, Cloudflare secrets in production):**
- `JWT_SECRET` - JWT signing secret
- `ENCRYPTION_KEY` - AES-256-GCM key for channel credentials
- `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_CHANNEL_SECRET`, `LINE_BOT_BASIC_ID` - LINE Messaging API
- `FB_PAGE_ACCESS_TOKEN`, `FB_APP_SECRET`, `FB_VERIFY_TOKEN` - Facebook Messenger (`FACEBOOK_PAGE_ACCESS_TOKEN` / `FACEBOOK_APP_SECRET` are accepted as aliases, `src/middleware/resource.ts`)
- `SHOPEE_ENV`, `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY`, `SHOPEE_PUSH_PARTNER_KEY`, `SHOPEE_PUSH_CALLBACK_URL` - Shopee Open Platform
- `SHOPEE_ORDERS_PROXY_SECRET` - Optional; Bearer secret for the read-only Shopee orders proxy, used only by the Odoo order import (endpoint disabled when unset)
- `ADDITIONAL_ALLOWED_ORIGINS` - Comma-separated extra CORS origins (`src/config/cors.ts`)

**Cloudflare Bindings (defined in wrangler.toml):**
- `DB` - D1 database
- `SESSIONS` - KV namespace for sessions
- `CACHE` - KV namespace for cache
- `API_METRICS` - Analytics Engine dataset
- `R2_BUCKET` - R2 bucket for files (`mcis-files`), `R2_BACKUP` - R2 bucket for backups (`mcis-backups`)
- `LINE_MESSAGE_QUEUE`, `LINE_MESSAGE_DLQ` - Cloudflare Queues
- Durable Objects: `CONVERSATION_ROOM`, `USER_CONNECTION`, `MESSAGE_BROADCASTER`, `DELAYED_MESSAGE_SCHEDULER`, `DISTRIBUTED_LOCK`, `LATEST_MESSAGE_COORDINATOR`, `CUSTOMER_CONVERSATION_DO`, `CUSTOMER_MESSAGE_DO`, `RATE_LIMITER`

## Environment Switching Guide

Vite picks the env file from the mode: `bun run dev` (frontend) uses `--mode development` and loads `frontend/.env.development`; `vite build` loads `frontend/.env.production`. No copying to `.env` is needed.

**Development:**

1. **Frontend:**
   ```bash
   cd frontend
   bun run dev        # remote backend per .env.development
   bun run dev:local  # points VITE_BACKEND_URL / VITE_API_BASE_URL at http://localhost:8787
   ```

2. **Backend:**
   ```bash
   # Ensure .dev.vars is configured
   bun run dev        # Connects to REMOTE resources
   bun run dev:local  # Uses the local D1 mirror (bun run db:sync:local first)
   ```

**Production (manual deploy only, from the repo root):**

```bash
bun run deploy:pages  # Frontend: builds with frontend/.env.production, verifies VITE_BACKEND_URL is baked in, deploys
bun run deploy        # Worker: uses wrangler.toml [vars] + Cloudflare secrets
```

`frontend/.env.production` is gitignored and required for local builds; the template is `frontend/.env.production.example`.

## Configuration Best Practices

1. **Always use configuration functions:**
   ```typescript
   // GOOD
   import { getBackendUrl } from '@/config/runtime';
   const url = getBackendUrl();

   // BAD - Never hardcode URLs
   const url = 'https://your-api-domain.example.com';
   ```

2. **Validate configuration on startup:**
   ```typescript
   // Frontend
   import { validateRuntimeConfig } from '@/config/runtime';
   validateRuntimeConfig(); // Throws if config invalid
   // Backend: validateRuntimeConfig(env) from src/config/runtime.ts
   ```

3. **Use environment detection:**
   ```typescript
   import { isDevelopment, isProduction } from '@/config/runtime';

   if (isDevelopment()) {
     console.log('Debug info'); // Only in development
   }
   ```

4. **TypeScript support:**
   ```typescript
   // frontend/src/vite-env.d.ts provides full autocomplete
   const url = import.meta.env.VITE_BACKEND_URL; //  Type-safe
   ```

5. **Never commit sensitive data:**
   - `frontend/.env.production` and `.dev.vars` are gitignored
   - Use `frontend/.env.example` / `frontend/.env.production.example` as templates
   - Store production secrets in Cloudflare Dashboard

## Same-Site Deployment Constraint (Auth Cookies)

**The frontend and backend MUST be deployed under the same registrable domain** (e.g. `mcis.daiwandist.com` + `mcis-backend.daiwandist.com`, both under `daiwandist.com`).

Why: authentication is **cookie-only** (`jwtAuth` reads the access token from a `SameSite=Strict; Secure` cookie — there is no `Authorization: Bearer` fallback). `SameSite=Strict` cookies are only sent on same-site requests, which has two consequences:

1. **Cross-site deployments cannot log in at all.** A frontend served from a different site (e.g. the raw `*.pages.dev` alias) can neither receive nor send the auth cookie against the custom-domain backend. `src/config/cors.ts` allows the `*.pages.dev` origins for previews, not as a supported login surface.
2. **Authenticated media loads via plain `<img src>`.** Endpoints like `/api/files/line-proxy/:id` sit behind `jwtAuth` and are consumed as direct image URLs (no `authenticatedFetch`). This works because a same-site `<img>` GET carries the cookie, and CSRF is only enforced on unsafe methods. On a cross-site deployment these images would 401 — but per point 1, such a deployment is already non-functional.

If a cross-site topology ever becomes a requirement, the fix is a deliberate auth-strategy change (e.g. `SameSite=None` cookies or HMAC-signed media URLs like `getSignedFileUrl`), not a per-endpoint workaround.

## Troubleshooting Configuration Issues

**Problem: "VITE_BACKEND_URL is not set" error / production page stuck at "載入中..."**
- Ensure `frontend/.env.development` (dev) or `frontend/.env.production` (build) exists
- Deploy the frontend only with `bun run deploy:pages`, which refuses a bundle without the URL

**Problem: WebSocket connection fails**
- Check `VITE_WEBSOCKET_URL` matches backend deployment
- Verify protocol: `wss://` for HTTPS, `ws://` for HTTP
- Use `getWebSocketUrl()` for automatic protocol conversion

**Problem: CORS errors in development**
- Ensure `VITE_FRONTEND_URL` matches actual dev server URL
- Check backend `FRONTEND_URL` / `ADDITIONAL_ALLOWED_ORIGINS`; the Vite dev server runs on port 5173

**Problem: Configuration not updating after change**
- Restart Vite dev server (`bun run dev`)
- Clear browser cache and reload
- Verify the env file for the active mode is in `frontend/`

See `docs/history/reports/HARDCODE_REMOVAL_COMPLETION_REPORT.md` for complete migration documentation.

## Related Files

**Configuration Files:**
- `frontend/.env.development` - Frontend development environment variables
- `frontend/.env.production` - Frontend production environment variables (gitignored)
- `frontend/.env.example`, `frontend/.env.production.example` - Templates
- `.dev.vars` - Backend development secrets (Cloudflare Workers)
- `frontend/src/config/runtime.ts` - **Frontend runtime configuration layer** - Layer 2 abstraction
- `src/config/runtime.ts` - **Backend runtime configuration layer** - Worker environment abstraction
- `frontend/src/vite-env.d.ts` - TypeScript type definitions for the environment variables
