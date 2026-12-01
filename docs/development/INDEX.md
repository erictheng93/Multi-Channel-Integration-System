#  Development Documentation

> Developer guides, testing infrastructure, and component documentation.

---

## Specs

- [BROADCAST_PHASE2_MULTI_TAG_SPEC.md](BROADCAST_PHASE2_MULTI_TAG_SPEC.md) - Multi-tag (AND / OR) broadcast audience, not yet implemented. Phase 1 shipped; see [../modules/broadcast.md](../modules/broadcast.md).

## Testing

Testing strategy and commands are in [../claude/TESTING.md](../claude/TESTING.md).

## Components (`components/`)

- [EmptyState.md](components/EmptyState.md) - `EmptyState` props, events, slots
- [FileUpload.md](components/FileUpload.md) - `FileUpload` props, events, `FileUploadItem`
- [LoadingSpinner.md](components/LoadingSpinner.md) - `LoadingSpinner` props
- [Login.md](components/Login.md) - Login page behaviour and validation

## Frontend (`frontend/`)

- [OPTIMISTIC_UI_UPDATE_GUIDE.md](frontend/OPTIMISTIC_UI_UPDATE_GUIDE.md) - Optimistic UI update pattern

## Tools (`tools/`)

- [ROUTE_CONFLICT_DETECTOR.md](tools/ROUTE_CONFLICT_DETECTOR.md) - `bun run check:routes` route conflict detector

---

*Back to [Main Index](../INDEX.md)*
