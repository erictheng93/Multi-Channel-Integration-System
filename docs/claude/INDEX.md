# Claude Code Documentation Index

Extended documentation for the Multi-Channel Customer Support System. CLAUDE.md contains concise AI instructions; these files provide detailed reference when needed.

## Detailed Guides

| Guide | File | Use When |
|-------|------|----------|
| Environment Configuration | [ENVIRONMENT_CONFIG.md](ENVIRONMENT_CONFIG.md) | Setting up env vars, switching dev/prod, configuring URLs |
| Testing Strategy | [TESTING.md](TESTING.md) | Writing tests, running test suites, test architecture |
| Route Registration | [ROUTE_REGISTRATION.md](ROUTE_REGISTRATION.md) | Adding API endpoints, debugging 401 errors, route conflicts |
| Team Management | [TEAM_MANAGEMENT.md](TEAM_MANAGEMENT.md) | Role hierarchy, multi-team support, sorting system |
| Hardcoding Best Practices | [../architecture/HARDCODING_BEST_PRACTICES.md](../architecture/HARDCODING_BEST_PRACTICES.md) | Constants management, coding standards |

## Quick Lookup

- **401 errors on new endpoints** → [ROUTE_REGISTRATION.md](ROUTE_REGISTRATION.md)
- **Environment variable issues** → [ENVIRONMENT_CONFIG.md](ENVIRONMENT_CONFIG.md)
- **CORS errors** → `src/config/cors.ts` (single source of truth; extra origins via `ADDITIONAL_ALLOWED_ORIGINS`)
- **Test failures** → [TESTING.md](TESTING.md)
- **Role/permission questions** → [TEAM_MANAGEMENT.md](TEAM_MANAGEMENT.md)
