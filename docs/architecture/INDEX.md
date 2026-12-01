#  Architecture Documentation

> System architecture design, Durable Objects, route registration, realtime presence and database design.

---

## Database (`database/`)

Database design and migration infrastructure.

- [MIGRATION_CHANGELOG.md](database/MIGRATION_CHANGELOG.md) - Migration notes and how to run migrations

### Subdirectories
- `seeds/update-admin.sql` - Template for resetting the admin password hash

---

## General Architecture

### Core Design Documents
- [SCHEMA.md](SCHEMA.md) - Database schema reference (generated from production by `bun run db:doc:schema`)
- [DURABLE_OBJECTS.md](DURABLE_OBJECTS.md) - The 9 Durable Objects, their alarms, and the WebSocket / customer-message paths
- [ROUTE_REGISTRATION_ORDER.md](ROUTE_REGISTRATION_ORDER.md) - Hono route registration priority
- [REALTIME_PRESENCE.md](REALTIME_PRESENCE.md) - Team presence and WebSocket metrics endpoints

### Best Practices
- [HARDCODING_BEST_PRACTICES.md](HARDCODING_BEST_PRACTICES.md) - Constants management

Earlier plans, reports and analyses (WebSocket, Durable Objects, performance, security, permission matrix) are in [`../history/architecture/`](../history/architecture/).

---

*Back to [Main Index](../INDEX.md)*
