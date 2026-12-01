# Route Registration Order ( Critical)

**WHY IT MATTERS**: In Hono framework, route registration order determines routing priority. Routes registered later **cannot override** earlier catch-all routes. This can cause route interception issues where endpoints return unexpected authentication errors.

## Route Registration Priority Levels

`src/index.ts` registers routes in this order. Global middleware (`app.use('*', ...)`: CORS at the top of the file, then `apiMetricsMiddleware`) runs before all of them.

```

 Priority 1 + 2: Pre-registry routes (public, signature-verified, or explicit auth)

 Registered BEFORE the Unified Route System:
   app.route('/api/integrations/shopee', shopeeOAuthRouter)   (src/index.ts)
   registerPreRegistryRoutes(app)                             (src/routes/pre-registry-routes.ts)

 registerPreRegistryRoutes mounts, in order:
   app.use() guards for /api/websocket/metrics, /metrics/history,
     /health-detail (jwtAuth + requireAdmin) and /migration-status (jwtAuth)
   /api/websocket        websocket-health.ts (health, readiness, liveness public)
   /api/team             team presence
   /api/websocket        websocket-main.ts (connect, migration-config)
   GET /api/system/config-check (jwtAuth + requireAdmin)
   /api/monitoring       public liveness only
   /api/files            public signed file proxy
   /api/admin/migrations admin-only
   POST|GET /api/webhook (LINE), ALL /api/webhooks/facebook
   /api/customer-ws, /api/customer-conversations
   app.use('/api/channels' and '/api/channels/*', jwtAuth), /api/channels
   /api/liff             public (LINE ID token verified in handler)

 WHY: These need direct access without interception from the
 unified route system, or declare their own middleware explicitly


 Priority 3: Unified Route System

 const routeRegistry = new RouteRegistry(app)
 routeGroups.forEach(group => routeRegistry.registerGroup(group))

 Modules are declared in src/core/route-config.ts; RouteRegistry
 (src/core/route-registry.ts) only calls app.route(prefix + path, handler)
 for each enabled module. It adds no middleware, health stubs or
 index routes of its own.

 Mounted: /api/auth, /api/system, /api/health, /api/conversations,
 /api/dashboard, /api/messages, /api/customers, /api/tags, /api/files,
 /api/auto-reply/{rules,schedules,logs,stats}, /api/teams,
 /api/notifications, /api/reports, /api/webhook

 WHY: Centralized route management for most endpoints


 Priority 4 (LOWEST): Fine-grained Individual Routes

 Registered AFTER the Unified Route System:
   /api/system        src/handlers/system-settings-router.ts
   /api/auth          change-password (src/modules/teams/handlers/password.ts)
   /api/activities
   /api/data/backup
   /api/broadcasts
   /api/debug         only when securityConfig.debug.enabled

 WHY: Specific endpoints that don't conflict with catch-all routes

```

The authoritative list of what must stay before / after the registry is `scripts/route-priority-manifest.json` (`preRegistry` / `postRegistry`, in source order). `bun run validate:routes` (`scripts/validate-route-order.ts`) checks `src/index.ts` and `src/routes/pre-registry-routes.ts` against it.

## Common Pitfalls & Solutions

**Problem**: New endpoint returns `401 Unauthorized` even without auth requirements

```typescript
// BAD: Register after unified route system
const routeRegistry = new RouteRegistry(app);
routeGroups.forEach(group => routeRegistry.registerGroup(group));

// This will be intercepted by unified system!
app.route('/api/myendpoint', myHandler); // TOO LATE
```

```typescript
// GOOD: Pre-register BEFORE unified route system
// (add it to registerPreRegistryRoutes in src/routes/pre-registry-routes.ts
//  and to preRegistry in scripts/route-priority-manifest.json)
app.route('/api/myendpoint', myHandler); // PRIORITY

const routeRegistry = new RouteRegistry(app);
routeGroups.forEach(group => routeRegistry.registerGroup(group));
```

## Route Registration Checklist

When adding a new API handler:

- [ ] **Does it need public access (no auth)?**
  - YES → Register BEFORE unified route system (Priority 1, `src/routes/pre-registry-routes.ts`)
  - NO → Can register in unified system (`src/core/route-config.ts`) or after (Priority 3-4)

- [ ] **Update the manifest** if the route is mounted directly on `app` before or after the registry: `scripts/route-priority-manifest.json`, then `bun run validate:routes`

- [ ] **Run the conflict detector**: `bun run check:routes` (`scripts/detect-route-conflicts.ts`; `check:routes:ci` runs in the pre-commit hook)

- [ ] **Verify with curl testing**
  ```bash
  curl https://your-domain.com/api/myendpoint
  # Should NOT return 401 if public endpoint
  ```

- [ ] **Add test coverage**
  - Test both authenticated and unauthenticated scenarios

- [ ] **Document in route registration section**
  - Add clear comments explaining WHY this route needs special positioning

See `docs/architecture/ROUTE_REGISTRATION_ORDER.md` for detailed guide, and `docs/reference/api/ROUTE_TABLE.md` for the complete runtime route table.

## Visual Route Registration Flow

```
src/index.ts Execution Flow:
┌───────────────────────────────────────────────────────┐
│ 1. Import handlers and middleware                     │
│    Global CORS + apiMetricsMiddleware (app.use('*'))  │
└───────────────────────────────────────────────────────┘
                    ↓
┌───────────────────────────────────────────────────────┐
│ 2. Pre-registry routes (Priority 1 + 2)               │
│ - /api/integrations/shopee                            │
│ - registerPreRegistryRoutes(app)                      │
│   (websocket, team presence, config-check,            │
│    monitoring, file proxy, admin migrations,          │
│    webhooks, customer conversations, channels, LIFF)  │
└───────────────────────────────────────────────────────┘
                    ↓
┌───────────────────────────────────────────────────────┐
│ 3. Register Priority 3: Unified Route System          │
│ - RouteRegistry.registerGroup()                       │
│ - Batch handler registration (src/core/route-config.ts)│
└───────────────────────────────────────────────────────┘
                    ↓
┌───────────────────────────────────────────────────────┐
│ 4. honoLogger, errorHandlingMiddleware,               │
│    security headers; GET /                            │
└───────────────────────────────────────────────────────┘
                    ↓
┌───────────────────────────────────────────────────────┐
│ 5. Register Priority 4: Fine-grained Routes           │
│ - /api/system (settings), /api/auth (change-password) │
│ - /api/activities, /api/data/backup, /api/broadcasts  │
│ - /api/debug (debug builds only)                      │
└───────────────────────────────────────────────────────┘
                    ↓
┌───────────────────────────────────────────────────────┐
│ 6. app.onError / app.notFound; export default         │
│    { fetch, queue, scheduled }                        │
└───────────────────────────────────────────────────────┘
```

## Debugging Route Issues

### Check Route Registration

`RouteRegistry` logs each module as it mounts it (` Registered: <name> -> <path>`), and `src/index.ts` logs the registry stats after `registerGroup`. `registerPreRegistryRoutes` logs each pre-registered group.

### Test Route Priority

```bash
# Test public endpoint (should work without auth)
curl https://your-domain.com/api/websocket/health

# Test protected endpoint (should require auth)
curl https://your-domain.com/api/conversations
```

### Inspect Route Conflicts

Look for routes that might create catch-all patterns:
- `app.route('/api/*', handler)` - Catches ALL /api/* routes
- `app.use('/api/*', middleware)` - Applies middleware to ALL /api/* routes
- A sub-router's `router.use('/*', jwtAuth)` applies to everything under its mount path

## Best Practices

1. **Group Related Routes**: Keep public endpoints together in `src/routes/pre-registry-routes.ts`
2. **Comment WHY**: Always explain why a route needs specific positioning
3. **Keep the manifest in sync**: `scripts/route-priority-manifest.json` is the source order `validate:routes` enforces
4. **Document Changes**: Update this file when adding new priority rules
5. **Use Explicit Middleware**: Prefer explicit middleware over catch-all patterns
