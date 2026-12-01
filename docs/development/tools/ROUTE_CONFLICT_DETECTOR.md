# Route Conflict Detector

**Script**: `scripts/detect-route-conflicts.ts` (run with Bun)
**Purpose**: Statically scan handler files for route registrations that Hono would resolve wrongly (a parameterised route registered before a literal one, or the same route registered twice).

---

## Usage

```bash
bun run check:routes         # one-off report
bun run check:routes:watch   # re-run on changes under src/modules and src/handlers (nodemon)
bun run check:routes:ci      # same scan, prints a hint on failure (used by pre-commit and CI)
```

The script takes no flags. It runs automatically in `.husky/pre-commit` (`check:routes:ci`).

## What it scans

- Files matching `src/**/*handler*.ts`, `src/**/handlers/*.ts` and `src/**/handler/*.ts`, excluding `.test.ts`, `.spec.ts`, `.d.ts` and `node_modules`.
- Registrations of the form `<receiver>.get|post|put|delete|patch|route('/path', ...)`, matched over the whole file so multi-line registrations count. Context accessors such as `c.req.get(...)`, `headers.get(...)` or `cache.get(...)` are ignored.

## What it reports

Routes are compared only within the same module (`src/modules/<name>`, with each non-index file under `handlers/` treated as its own sub-app, plus `src/handlers/<file>` and `src/index.ts`).

| Severity | Meaning | Exit code |
|----------|---------|-----------|
| HIGH | Same method and same path registered twice (repeated `.route()` mounts of one path are allowed) | 1 |
| MEDIUM | A parameterised or wildcard route registered before a literal route of the same segment count (e.g. `/:id` before `/stats`), so the literal is unreachable | 1 |
| LOW | Other overlaps, advisory only | 0 |

Different HTTP methods never conflict. Exact-method routes with different segment counts never conflict in Hono; only `.route()` mounts and `*` wildcards can match across segment counts. Within one file, source order is registration order; across files of the same module the script cannot see mount order, so it reports the overlap and a human must confirm which one wins.

## Fixing a report

Register the more specific (literal) path before the parameterised one. For cross-file cases, see `docs/claude/ROUTE_REGISTRATION.md` and the priority levels in `src/index.ts`.

## Limits

- Static text scan only: conditionally registered routes and routes built from variables are not seen.
- It does not know the runtime route table. `docs/reference/api/ROUTE_TABLE.md` is the generated list of what is actually registered.
