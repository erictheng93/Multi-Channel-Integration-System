# ADR 0002 - Message Lifecycle and Consistency Guarantees

Status: Partly superseded on 2026-12-01 — failure drills 1-3 relied on the staging-only `/api/ops/drills/run` route, which was deleted because no staging environment exists; the guarantees and drill 4 still stand.

- **Status:** Accepted
- **Date:** 2026-06-10
- **Deciders:** Eric (project owner)
- **Related code:** `src/index.ts`,
  `src/durable-objects/DelayedMessageScheduler.ts`,
  `src/durable-objects/services/broadcaster-delivery-service.ts`,
  `src/durable-objects/services/broadcaster-helpers.ts`,
  `src/modules/websocket/services/durable-object-client.ts`,
  `wrangler.toml`

## Context

The backend uses Cloudflare Durable Objects, Queues, KV, R2, and D1 together.
That is appropriate for this system, but message delivery crosses several
stateful boundaries:

- LINE async delivery uses `LINE_MESSAGE_QUEUE` and `LINE_MESSAGE_DLQ`.
- Delayed messages use Durable Object alarms and D1 state.
- WebSocket fan-out uses `MessageBroadcaster` queues persisted in Durable
  Object storage.
- Runtime routing and queue exports are wired from `src/index.ts`.

The primary operational risk is not one bad API call. It is inconsistent state
after retry, alarm, broadcast, or partial infrastructure failure.

## Decision

Document and preserve these guarantees:

| Area | Guarantee | Boundary |
|------|-----------|----------|
| D1 message state | D1 is the source of truth for persisted conversation and delayed-message records. | D1 writes must complete before a message is treated as durable. |
| Queue processing | Queue handlers may process at least once. | Consumers must be idempotent by message id or delivery id. |
| Durable Object alarm processing | Alarms may be delayed or retried by the platform. | Alarm handlers must re-read durable state before sending. |
| WebSocket broadcast | Broadcast is best-effort real-time delivery. | Clients must reconcile from HTTP/D1-backed APIs after reconnect. |
| DO broadcast queue | `MessageBroadcaster` persists queued events and retry metadata in DO storage. | Queue overflow may evict lower-priority events; this is acceptable only for real-time hints. |
| DLQ | `LINE_MESSAGE_DLQ` is the terminal queue for failed async LINE delivery. | The Worker drains it: payload kept 30 days in KV `CACHE` (`dlq:line:<id>`) and a webhook failure alert raised. Operators must check those alerts before declaring a delivery incident resolved. |

## Required Failure Drills

Run these before changing queue, alarm, or broadcast code:

1. Queue retry drill: call the staging-only `POST /api/ops/drills/run`
   endpoint and verify the `queue-retry` result reports `ackCount: 0` and
   `retryCount: 1`.
2. Durable Object alarm drill: call the staging-only `POST /api/ops/drills/run`
   endpoint and verify the `do-alarm` result schedules an update, manually
   triggers the alarm, and drains the queue back to `queueSize: 0`.
3. Broadcast failure drill: call the staging-only `POST /api/ops/drills/run`
   endpoint and verify the `broadcast-failure` result reports `failed: 1`
   with HTTP 200 from the broadcaster.
4. Reconnect reconciliation drill: disconnect a WebSocket client during message
   creation and verify the client recovers missing state through HTTP fetch.
   Automated as a Playwright E2E spec:
   `frontend/tests/e2e/playwright/websocket/reconnect-reconciliation.spec.ts`
   (run with `bunx playwright test` from `frontend/`; all API/WS traffic is
   mocked in-page, so the drill never touches production).

The operational drill endpoint is unavailable outside staging. In staging it
requires `OPERATIONAL_DRILLS_ENABLED=true` and the `OPERATIONAL_DRILL_TOKEN`
Cloudflare secret sent as `x-ops-drill-token`.

> Note: per the deployment policy (REMOTE PRODUCTION ONLY), no staging
> environment is provisioned in `wrangler.toml`, so drills 1-3 are
> intentionally inert — the endpoint guard keeps them disabled everywhere
> unless a staging environment is ever reintroduced by an explicit policy
> change.

## Operational Checks

- Use `bun run check:backend` before code changes are considered ready.
- Use `bun run validate:all` when touching route or runtime config.
- Use production resource commands only with an explicit
  `MCIS_CONFIRM_PRODUCTION=allow:<target>` confirmation.
- Check `LINE_MESSAGE_DLQ`, queue metrics, and Durable Object error logs during
  incident review.

## Consequences

Positive:

- The system has a single written contract for at-least-once queue behavior,
  delayed-message alarm behavior, and best-effort WebSocket delivery.
- Future changes have concrete drills instead of relying on comments in route
  or handler registration code.

Negative / accepted trade-offs:

- WebSocket delivery is explicitly not exactly-once. This keeps the real-time
  path fast, but clients must continue to reconcile after reconnect.
- Reconnect reconciliation is automated as a browser-level Playwright E2E
  drill (see drill 4 above). It covers conversation-list reconciliation after
  an abnormal disconnect; message-level reconciliation inside an open
  conversation view is still only covered by unit tests.
