# Testing Strategy

## WebSocket / Durable Object Tests

Durable Object and WebSocket behaviour is covered by unit tests in `tests/unit/durable-objects/`
and `tests/unit/services/` (run by `test:backend:ci`). There is no separate WebSocket config,
load-test or stress-test runner.

## Frontend Testing (254 files / 3810 tests as of 2026-12-01)

Vitest (`frontend/vitest.config.ts`) collects `src/**/*.test.ts` and `tests/**/*.test.ts` under `frontend/`:
- **Unit tests** next to components, composables, stores and services, and in `frontend/tests/unit/`
- **Integration tests** in `frontend/tests/integration/`
- **Visual regression**: `bun run test:vrt` (CSS snapshot + Playwright pixel)
- **E2E**: `bun run test:e2e` (Playwright, `frontend/tests/e2e/`)

Key test setup:
- `frontend/vitest.setup.ts` - Global test configuration
- `frontend/src/test/setup.ts`, `frontend/src/test/component-setup.ts` - Shared setup

## Backend Testing (247 files / 2508 tests as of 2026-12-01)

Root `vitest.config.ts`, setup `tests/vitest.setup.backend.ts`. `test:backend:ci` runs:
- `tests/unit/` - Unit tests by area (`handlers/`, `services/`, `durable-objects/`, `middleware/`, `modules/`, …)
- `tests/modules/` - Module-level tests
- `tests/integration/`, `tests/contract/`, `tests/database/`, `tests/edge-cases/`

## Running Tests

### Frontend Tests

```bash
cd frontend

# Run all tests
bun run test

# Run with coverage
bun run test:coverage

# Run once (no watch)
bun run test:run

# Run specific test file
bun run test -- tests/unit/<path>/MyComponent.test.ts

# Interactive test UI
bun run test:ui
```

### Backend Tests

```bash
# Full backend suite, exactly as CI runs it (root vitest.config.ts, include tests/**)
bun run test:backend:ci

# Subsets
bun run test:unit
bun run test:modules
bun run test:handlers:unit

# Run specific test file
bunx vitest run tests/unit/handlers/export.test.ts

# Opt-in: measure D1 rows_read of the dashboard queries on a local workerd D1
bun run test:perf:rows-read
```

Backend tests must live under `tests/`; a `*.test.ts` under `src/` is outside the
root config's include and never runs.

## Mock Standard (IMPORTANT)

**This project uses `vi.fn()` with manual chainable mocks as the standard pattern.**

Do NOT reintroduce MockFactory, DatabaseTestEnvironment or similar mock frameworks. Those were abandoned migration attempts and have been removed.

### Standard Pattern

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Each test file creates its own mocks
function createMockDb() {
  const chain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
  };
  return {
    select: vi.fn(() => chain),
    insert: vi.fn(() => ({ values: vi.fn().mockReturnThis(), returning: vi.fn() })),
    update: vi.fn(() => ({ set: vi.fn().mockReturnThis(), where: vi.fn() })),
    delete: vi.fn(() => ({ where: vi.fn() })),
  };
}

beforeEach(() => {
  vi.clearAllMocks(); // NEVER use vi.restoreAllMocks() — it breaks vi.mock() factories
});
```

### Key Rules

1. **Each test creates its own mocks** — tailored to what it needs
2. **Use `vi.clearAllMocks()` in `beforeEach`** — NOT `vi.restoreAllMocks()`
3. **Use `vi.hoisted()`** for mock functions inside `vi.mock()` factories
4. **Active helpers** are in `tests/helpers/` — see `tests/helpers/README.md` for what's available

### Active Test Helpers

| Helper | Purpose |
|--------|---------|
| `tests/helpers/mockDrizzle.ts` | Drizzle ORM mock utilities |
| `tests/helpers/mockKV.ts` | Cloudflare KV mock |
| `tests/helpers/sqlite-d1.ts` | In-memory SQLite D1 with real migrations |

## Test Best Practices

1. **Mock External Dependencies**: Always mock D1, KV, R2, and Durable Objects
2. **Use Active Helpers Only**: See `tests/helpers/README.md` for current helpers
3. **Test Real-time Features**: Ensure WebSocket events are properly tested
4. **Coverage Goals**: Maintain >80% coverage for critical paths
5. **Performance Testing**: Query-cost measurements are opt-in (`bun run test:perf:rows-read`)

## Related Documentation

- `frontend/vitest.config.ts` - Frontend test configuration
- `tests/helpers/README.md` - Active test helpers and mock standard
- `tests/helpers/` - Test utility functions and mocking helpers
- `vitest.config.ts` - Backend test configuration
