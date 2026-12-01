# Route Registration Order Guide

> ** CRITICAL**: This document explains why route registration order matters in Hono framework and how to avoid route interception issues.

## Table of Contents

1. [Overview](#overview)
2. [Why Route Registration Order Matters](#why-route-registration-order-matters)
3. [The Four Priority Levels](#the-four-priority-levels)
4. [Common Problems & Solutions](#common-problems--solutions)
5. [Implementation Guide](#implementation-guide)
6. [Testing & Validation](#testing--validation)
7. [Best Practices](#best-practices)

---

## Overview

In the Hono web framework used by this application, **route registration order determines routing priority**. Routes registered first have higher priority than routes registered later. This becomes critical when dealing with catch-all routes or route patterns that might overlap.

### Key Principle

**Routes registered later CANNOT override routes registered earlier with catch-all patterns.**

```typescript
// PROBLEM: Later registration gets intercepted
app.use('/api/*', someMiddleware); // Catch-all registered first
app.route('/api/myendpoint', myHandler); // Never reached without someMiddleware!

// SOLUTION: Register specific routes first
app.route('/api/myendpoint', myHandler); // Registered first, has priority
app.use('/api/*', someMiddleware); // Catch-all registered later
```

---

## Why Route Registration Order Matters

### The Problem

Our application uses a **Unified Route Registry System** (`src/core/route-registry.ts`) that batch-registers multiple route groups at once. This system may create catch-all routes that intercept requests meant for specific endpoints.

A module router that declares `use('*', jwtAuth, ...)` (for example `src/modules/data/handlers/backup.ts`) applies that middleware to every path under its mount prefix, so a public endpoint under the same prefix that is registered afterwards returns 401.

---

## The Four Priority Levels

Routes in `src/index.ts` MUST be registered in this specific order:

```

 Global middleware (before any route)
 CORS middleware (src/config/cors.ts), apiMetricsMiddleware (Analytics Engine)


 Priority 1 + 2: Pre-registry routes (BEFORE unified route system)
 app.route('/api/integrations/shopee', shopeeOAuthRouter)
 registerPreRegistryRoutes(app)  // src/routes/pre-registry-routes.ts

 Public:
 /api/websocket/health, /readiness, /liveness
 /api/monitoring/health
 /api/files/public/*, /api/files/download/:attachmentId (file proxy)
 /api/webhook (LINE, signature-verified), /api/webhooks/facebook
 /api/liff/*
 /api/integrations/shopee OAuth callback

 Explicit auth middleware + handler:
 app.use('/api/websocket/metrics', jwtAuth, requireAdmin())  (also /metrics/history, /health-detail)
 app.use('/api/websocket/migration-status', jwtAuth)
 /api/websocket/connect (websocketAuth)
 /api/team/presence (jwtAuth inside the handler)
 /api/system/config-check (jwtAuth + requireAdmin)
 /api/admin/migrations/*
 /api/customer-ws, /api/customer-conversations/*
 app.use('/api/channels', jwtAuth) + app.route('/api/channels', ...)

 WHY:
 These endpoints need direct access without middleware
 interception from the unified route system.


 Priority 3: Unified Route System

 const routeRegistry = new RouteRegistry(app);
 routeGroups.forEach(group => {
 routeRegistry.registerGroup(group);
 });

 Registered Modules (src/core/route-config.ts):
 /api/auth, /api/system, /api/health
 /api/conversations, /api/dashboard, /api/messages,
 /api/customers, /api/tags, /api/files,
 /api/auto-reply/{rules,schedules,logs,stats}
 /api/teams, /api/notifications, /api/reports, /api/webhook

 WHY:
 Centralized route management for most endpoints. Module
 routers apply their own auth (per route or via use('*'))
 and can intercept later registrations under the same prefix.


 Priority 4 (LOWEST): Fine-grained Individual Routes

 /api/system (system-settings-router)
 /api/auth (change-password)
 /api/activities
 /api/data/backup
 /api/broadcasts
 /api/debug (only when securityConfig.debug.enabled)

 WHY:
 These are specific endpoints that don't conflict with
 catch-all routes from the unified system. They can be
 registered after without issues.


```

`scripts/route-priority-manifest.json` lists the pre-registry and post-registry registrations in source order; `bun run validate:routes` compares it against `src/index.ts` and `src/routes/pre-registry-routes.ts`.

---

## Common Problems & Solutions

### Problem 1: New Endpoint Returns 401 Unauthorized

**Symptoms:**
```bash
$ curl https://your-domain.com/api/myendpoint
{"error":"Missing or invalid authorization header"} # 401
```

**Even though:**
- The handler has no authentication checks
- The endpoint is marked as public
- The code looks correct

**Root Cause:**
The endpoint is registered AFTER the unified route system, which has a catch-all route that intercepts it and applies authentication middleware.

**Solution:**
Move the registration to BEFORE the unified route system (Priority 1).

```typescript
// BAD: Registered after unified system
const routeRegistry = new RouteRegistry(app);
routeGroups.forEach(group => routeRegistry.registerGroup(group));

// This will be intercepted!
app.route('/api/myendpoint', myHandler); // TOO LATE

// GOOD: Pre-register before unified system
// Register public endpoint first
app.route('/api/myendpoint', myHandler); // PRIORITY

const routeRegistry = new RouteRegistry(app);
routeGroups.forEach(group => routeRegistry.registerGroup(group));
```

### Problem 2: Route Not Found (404)

**Symptoms:**
```bash
$ curl https://your-domain.com/api/myendpoint
{"error":"Not Found","message":"The requested endpoint was not found"} # 404
```

**Possible Causes:**
1. **Typo in route path** - Check spelling and case sensitivity
2. **Route not registered** - Ensure `app.route()` is called
3. **Wrong HTTP method** - Verify GET/POST/PUT/DELETE matches
4. **Module not enabled** - Check if module is enabled in route config

**Solution:**
Use the validation tool to check:
```bash
bun run validate:routes
```

### Problem 3: Duplicate Route Registrations

**Symptoms:**
The validation tool shows warnings about duplicate routes.

**Why It Matters:**
- Later registration overrides earlier one (unintended behavior)
- Can cause confusion and bugs
- Violates single responsibility principle

**Solution:**
Review and remove duplicate registrations. Ensure each route is registered only once.

---

## Implementation Guide

### When Adding a New API Endpoint

Follow this checklist:

#### Step 1: Determine Authentication Requirements

```typescript
// Question: Does this endpoint need public access (no auth)?
//
// YES Register at Priority 1 (BEFORE unified system)
// NO Can register in unified system (Priority 3) or after (Priority 4)
```

#### Step 2: Choose Registration Location

```typescript
// For PUBLIC endpoints (Priority 1)
// Location: registerPreRegistryRoutes() in src/routes/pre-registry-routes.ts
// (also add the entry to scripts/route-priority-manifest.json)
app.route('/api/myendpoint', myHandler);

// For AUTHENTICATED endpoints (Priority 3 or 4)
// Location: either src/core/route-config.ts or after the RouteRegistry block in src/index.ts

// Option A: Add to unified route system (src/core/route-config.ts)
createRouteModule({
 name: 'mymodule',
 path: '/mymodule', // group prefix '/api' is prepended
 handler: myHandler, // the handler applies jwtAuth itself
 description: 'My module',
 dependencies: ['auth']
})

// Option B: Register individually after unified system
app.route('/api/myendpoint', myHandler); // myHandler applies jwtAuth itself
```

#### Step 3: Add Documentation Comments

```typescript
// ==================== PRE-REGISTER My Endpoint ====================
//
// MUST BE REGISTERED *BEFORE* UNIFIED ROUTE SYSTEM
//
// WHY:
// This endpoint must be publicly accessible for [reason].
// Registering before unified system prevents auth middleware interception.
//
// ROUTES:
// GET /api/myendpoint/action1 (Public)
// POST /api/myendpoint/action2 (Public)
//
// =======================================================================

import myHandler from './handlers/my-handler';
app.route('/api/myendpoint', myHandler);
```

#### Step 4: Test with Diagnostic Route

```typescript
// Add both production and diagnostic routes
app.route('/api/myendpoint', myHandler); // Production
app.route('/test-myendpoint', myHandler); // Diagnostic

// Test diagnostic route first
// $ curl https://your-domain.com/test-myendpoint
// If it works, then the handler is fine

// Test production route
// $ curl https://your-domain.com/api/myendpoint
// If this fails but diagnostic works, route registration order is the problem
```

#### Step 5: Validate and Test

```bash
# Run validation tool
bun run validate:routes

# Test endpoints
curl https://your-domain.com/api/myendpoint

# Run the backend test suite
bun run test:backend:ci
```

#### Step 6: Clean Up

```typescript
// Remove diagnostic route before deployment
// app.route('/test-myendpoint', myHandler); // Remove this line
```

---

## Testing & Validation

### Automated Validation Tool

Run the route registration order validation tool:

```bash
# Basic validation
bun run validate:routes

# CI/CD validation (fails on errors)
bun run validate:routes:ci

# Validate all configurations
bun run validate:all
```

### Tool Output Example

```

 Route Registration Order Validation Report


 Unified Route System found at line 280

 ERRORS:

 Line 450: /api/myendpoint
 Issue: Public endpoint registered AFTER Unified Route System
 Fix: Move this registration to BEFORE line 280

 WARNINGS:

 Line 770: /api/test-myendpoint
 Issue: Test/debug route found in production code
 Suggestion: Remove diagnostic routes before deployment


 Summary:
 Errors: 1 Must fix before deployment
 Warnings: 1 Consider addressing
 Info: 0

```

### Manual Testing

```bash
# Test public endpoint (should NOT require auth)
curl https://your-domain.com/api/websocket/health
# Expected: 200 OK with {"status":"healthy",...}
# Not expected: 401

# Test admin endpoint (should require auth)
curl https://your-domain.com/api/websocket/metrics
# Expected: 401

# Test with a valid admin token
curl -H "Authorization: Bearer $TOKEN" https://your-domain.com/api/websocket/metrics
# Expected: 200 OK with metrics data
```

---

## Best Practices

### 1. Follow the Four Priority Levels

Always register routes according to the priority levels documented above. Don't deviate unless you have a very good reason and document it extensively.

### 2. Use Clear Comments

Add detailed comments explaining WHY a route needs to be registered at a specific location:

```typescript
// GOOD: Clear explanation
// ==================== CRITICAL: PRE-REGISTER MY ENDPOINT ====================
// MUST be registered BEFORE unified route system to prevent auth interception.
// Public endpoint (/health) needs direct access for monitoring.
// =================================================================================
app.route('/api/myendpoint', myHandler);

// BAD: No explanation
app.route('/api/myendpoint', myHandler);
```

### 3. Test Both Positions

When adding a new handler, test it in both positions:

```typescript
// Test 1: Register AFTER unified system
// ... register after ...
// curl test Does it work? If yes, no special handling needed.
// If no, proceed to Test 2.

// Test 2: Register BEFORE unified system
// ... move to before ...
// curl test Does it work now? If yes, keep it there and document why.
```

### 4. Use the Validation Tool

Always run the validation tool before committing:

```bash
bun run validate:routes
```

The pre-commit hook (`.husky/pre-commit`) runs `bun run check:routes:ci` (route conflict detector); `validate:routes` is not part of it, so run it yourself.

### 5. Remove Diagnostic Routes

Always remove test/diagnostic routes before production deployment:

```typescript
// REMOVE before deployment
// app.route('/debug-myendpoint', myHandler);
```

### 6. Document in Multiple Places

When making route registration order changes, update:

1. **Code comments** in `src/index.ts` / `src/routes/pre-registry-routes.ts`
2. **`scripts/route-priority-manifest.json`**
3. **CLAUDE.md** Route Registration Order section
4. **This document** (ROUTE_REGISTRATION_ORDER.md)
5. **Commit message** with clear explanation
6. **PR description** with before/after examples

### 7. Monitor Production

After deployment, verify endpoints work correctly:

```bash
# Automated monitoring script
bun run health:check:all

# Manual verification
curl https://your-domain.com/api/websocket/health
```

---

## Quick Reference

### Checklist for New Endpoints

- [ ] Determine if endpoint needs public access
- [ ] Choose correct priority level
- [ ] Add to appropriate location (src/routes/pre-registry-routes.ts, src/core/route-config.ts or src/index.ts)
- [ ] Add clear documentation comments
- [ ] Test with diagnostic route first
- [ ] Run validation tool: `bun run validate:routes`
- [ ] Test production endpoint
- [ ] Remove diagnostic routes
- [ ] Add E2E tests
- [ ] Update documentation
- [ ] Verify in production after deployment

### Common Commands

```bash
# Validate route order
bun run validate:routes

# Validate all configuration
bun run validate:all

# Test a public endpoint
curl https://your-domain.com/api/websocket/health

# Run the backend test suite
bun run test:backend:ci
```

### Key Files

- `src/index.ts` - Main route registration file
- `src/routes/pre-registry-routes.ts` - Priority 1/2 registrations
- `scripts/route-priority-manifest.json` - Source-order contract for the validation tool
- `src/core/route-registry.ts` - Unified route system
- `src/core/route-config.ts` - Route configuration
- `scripts/validate-route-order.ts` - Validation tool
- `CLAUDE.md` - Developer best practices
- `docs/architecture/ROUTE_REGISTRATION_ORDER.md` - This document

---

## Support

If you encounter route registration issues:

1. **Run the validation tool**: `bun run validate:routes`
2. **Check this document** for your specific problem
3. **Review CLAUDE.md** "Route Registration Order ( Critical)" section
4. **Use diagnostic routes** to isolate the issue
5. **Check recent commits** for similar fixes (search for "route registration")

---

**Last Updated**: 2026-12-01
**Validation Tool**: scripts/validate-route-order.ts
