# WHS-only implementation status and continuation — WP00–WP14

Updated: 2026-12-11. WHS-owned scope only. Work-package names and acceptance gates follow the prior ZAYROVI×WHS PDF; this document does not redefine them. ZAYROVI responsibilities are mentioned only as explicit dependencies/contract owners.

## Branch and safety

- WHS project path: `/home/user/Core-wh/backend`.
- Work continues on `arena/85f5747c-core-wh`, which merged `arena/display-live-r3` (the former
  `arena/continuation-20261211-whs` tip) on top of master's display/printer work. Only
  `backend/prisma/schema.prisma` overlapped and merged cleanly.
- Preserved baseline: `bd336f9 feat(whs): expose authorized purchase card projections`.
- Latest WHS feature commit: `72eb4ad feat(whs): add purchase projections and inventory reservations`.
- Both remote branches now exist: `origin/arena/continuation-20261211-whs` and
  `origin/arena/display-live-r3` resolve to `55be66e`. The earlier note that no remote
  branch existed is superseded — the push succeeded in a later session.
- No migration was applied to any PostgreSQL database. No production settings changed.

## Evidence boundaries

- Unit/spec tests, Prisma schema validation/generation and Nest build are local evidence.
- No PostgreSQL server/database is available in this workspace, and Docker/Podman are unavailable. Therefore no actual HTTP receiver → PostgreSQL transaction → independent read-after-write was executed.
- No Render service/origin or secrets are known from the workspace. No Render test was run.
- A migration file in the worktree is not proof of application; never claim it was deployed.

## WHS-owned work packages

| WP | WHS responsibility | Status and next work |
|---|---|---|
| WP00 | Preserve WHS baseline, branch and existing physical warehouse systems. | Active branch and baseline recorded above; preserve local work and never replace existing modules. |
| WP01 | Implement WHS side of the versioned inbound contract: strict DTO, auth guard, header/body identity, stable ACK/errors and idempotent content handling. | Purchase Card v1 DTO/controller/receiver exists locally. Add executable cross-repo fixture parity and real HTTP auth/negative/ACK tests; CRM remains owner of the cross-system boundary. |
| WP02 | Receive fulfillment-group references without creating a second master Commerce Order. | WHS Purchase Card stores `masterOrderReference`/opaque customer reference; reservation schema stores `fulfillmentGroupRef`. Prove lineage in end-to-end projection and guard group isolation. |
| WP03 | No payment/deposit ownership. | WHS must not create, adjust or roll back a ZAYROVI payment/deposit. Accept only eligible dispatched Purchase Cards; ACK only warehouse projection state. |
| WP04 | Persist inbound Purchase Card → Expected Arrival + parcel/shipment/carton projections, without marking physical receipt or creating inventory. | Local implementation is included in `72eb4ad`: `schema.prisma`, DTO, controller, receiver service/specs and additive migrations. ACK includes projection and Expected Arrival identifiers. Prisma validate/generate/build and the Purchase Card specs passed locally; combined current targeted suite passed 152/152. Still needs disposable PostgreSQL migration review, authenticated live HTTP, DB read-after-write and authorized-read test. |
| WP05 | WHS receiver idempotency and conflict semantics; report stable CREATED/REPLAY ACK and deterministic changed-content conflict. | Service/controller tests exist; no live HTTP or timeout-after-commit test against PostgreSQL. Add receiver resilience and replay proof in isolated integration environment. |
| WP06 | Receiving, carton/parcel identity, barcode scans, discrepancies/photos and authorization. | Existing WHS implementation has extensive tests. Targeted run passed 152 tests across reservations, receiving, assignments, fulfillment and Purchase Card suites. Remaining: actual DB-backed partial/damage/short/overage and photo authorization, then durable CRM milestone delivery/read-after-write. |
| WP07 | Emit sanitized warehouse milestones to the CRM intermediary; WHS does not own customer timelines or customer notifications. | Receiving internal event behavior exists, but a durable outbound WHS→CRM event outbox/HTTP delivery path is not qualified. Define and version event envelope with ZAYROVI before implementation; add dedupe, retry and delivery audit. |
| WP08 | Own physical ledger and authoritative availability. ArticleUnits are per-piece physical records created during receiving/operational flows. | Current ArticleUnit model is present. Reservation queries only STORED units in locations in the selected warehouse. A separately qualified availability API/reconciliation/read freshness contract is still missing. |
| WP09 | Physical reservation/release/expiry against ArticleUnits; prevent oversell and preserve audit. | Initial Reservation module/schema/migration and pick-consumption guard are committed in `72eb4ad`. Tests cover create/replay, changed-content conflict, insufficient physical stock rollback, expiry and release. **Added in this session:** release-versus-pick race (a CONSUMED allocation is never freed by `release`, the audit records `consumedUnitsRetained`), expiry-vs-pick (an expired sweep never releases a consumed unit), and `FULFILLED_RESERVATION_CANNOT_RELEASE`. Still open: DB-backed concurrency/serializable retry, fulfil/partial completion against real PostgreSQL, migration SQL review. Do not expose as ZAYROVI integration until an API contract is agreed. |
| WP10 | Pick/pack/outbound shipment/tracking owned by WHS, driven by authorized stock group references. | Existing fulfillment flows are present. The guard blocks using a held ArticleUnit without its matching reservation and consumes its allocation inside the pick transaction. **Added in this session:** `reservation-pick.spec.ts` (13 tests) covers allocation consumption (FULFILLED vs PARTIALLY_FULFILLED), refusal for an unrelated order/group, refusal when the supplied reservation does not hold the unit, expiry races, the mid-transaction hold loss, and the released-then-reusable path. **Fixed a real defect:** the pick used to fall back to the pre-flight allocation snapshot (`transactionalAllocation ?? activeAllocation`), so a hold released between the two reads still consumed a stale reservation. The in-transaction read is now authoritative. Still open: reservation-aware flow against real PostgreSQL, pick-short, pack/shipment/tracking, order/group isolation at DB level. |
| WP11 | WHS-owned France→Tunisia transfer aggregate, physical dispatch/transit/arrival/receipt and exactly-once inventory handoff. | No dedicated transfer aggregate found in the inspected schema/source. Implement additive WHS model/API and tests after documenting the WHS transfer states and inventory ownership handoff; do not create a second inventory authority. |
| WP12 | Execute independent physical Stock and inbound Procurement projections so Hybrid remains one external master order with linked groups. | Purchase Card projection and Reservation group reference are groundwork only. Need stock/procurement/hybrid tests and independent partial completion without duplicate master order. |
| WP13 | WHS least-privilege API auth, role/application permissions, audit correlation, secrets and operator recovery. | Integration API key guard, access-controlled reads and audit foundations exist. Reservation endpoints require inventory permissions and append audit events. Remaining: credential rotation/replay, negative auth, audit correlation tests, operational DLQ/replay, secret-free logs and PII review. |
| WP14 | End-to-end warehouse qualification/release evidence. | Not qualified. Requires isolated PostgreSQL + both services: Purchase Card, read-after-write, replay/conflict, partial/damage receiving, events, reservation/stock fulfillment, France→Tunisia transfer, Hybrid, customer isolation and outage/retry. Preserve redacted payloads, IDs, DB row reads and test/commit references. |

## Local verification recorded for this worktree

Baseline (from `72eb4ad`, before the current session):
- `DATABASE_URL` was supplied only as the documented `.env.example` placeholder for Prisma CLI parsing; Prisma did not connect to a server.
- `prisma validate`: passed.
- `prisma generate`: passed.
- Targeted Jest run: 17 suites, 152 tests passed.
- `npm run build`: passed.
- `git diff --check`: passed after whitespace correction.
- These results do **not** prove PostgreSQL migration execution, database persistence, live HTTP, or Render readiness.

Current session (2026-12-11, on `arena/85f5747c-core-wh`):
- `prisma generate`: passed. `binaries.prisma.sh` is unreachable from this sandbox, so the
  query/schema engines were pin-pointed through `PRISMA_QUERY_ENGINE_LIBRARY` /
  `PRISMA_SCHEMA_ENGINE_BINARY`; the generated client contains every reservation model.
- `npx tsc --noEmit`: clean, no errors.
- `npx jest`: **35 suites / 377 tests passed** (up from 34 / 361 before this session;
  +1 suite, +16 tests).
- `python3 tools/migration-audit-reservations.py`: **44/44 invariants hold**. The script is
  offline (no database) and verified to fail (exit 1) when a `DROP` is injected, so it is a
  real gate rather than a rubber stamp.
- Mutation checks on both new guards: reverting `orderSortingAssign` to the stale-snapshot
  fallback fails exactly one test; widening `release` to free CONSUMED allocations fails two.
  No guard is untested.

Still NOT proven anywhere in this document: PostgreSQL migration execution, serializable
retry under real concurrency, live HTTP, or Render readiness.

## WHS execution order

1. ~~Finish WP09 + WP10 Reservation vertical slice: tests for allocation consumption by the matching order/group, release and expiry races, and proof an unrelated order cannot use held units. Inspect SQL migration and generated Prisma diff; never run production migration.~~
   **DONE (unit level, 2026-12-11).** `reservation-pick.spec.ts` (13 tests) + `reservations.service.spec.ts` (8 tests) prove allocation consumption by the matching group, rejection for any unrelated order/group, release-versus-pick, expiry-versus-pick and the released-then-reusable path. Mutation checks confirm each guard is load-bearing. Two defects were fixed: stale-snapshot fallback in `orderSortingAssign`, and `release` now reports `consumedUnitsRetained`. Still NOT proven: real PostgreSQL concurrency, serializable retry under load, and applied migrations.
2. Complete WP04/WP05 receiver qualification with a disposable PostgreSQL test DB and real Nest HTTP. Capture exact inbound card, Expected Arrival, shipment/carton IDs, replay result and changed-content conflict from DB/read API.
3. Define WHS→CRM milestone contract (WP01/WP06/WP07) with stable event identity and sanitized fields; implement a durable WHS event outbox only after the contract is aligned.
4. Complete availability contract (WP08), then stock pick/pack/ship integration (WP10) and Hybrid (WP12).
5. Add WHS transfer aggregate and France→Tunisia lifecycle (WP11) with exactly-once inventory receipt.
6. Finish security/ops gates (WP13) and full disposable end-to-end matrix (WP14).
7. Commit each WHS-owned unit only after its gates pass. Push only to the explicitly authorized WHS branch target; no merge or production actions.

## WHS API and environment facts

- Global API prefix: `/api`; URI versioning defaults to `/v1`.
- Purchase Card receiver: `POST /api/v1/integrations/purchase-cards`.
- Authorized Purchase Card read routes: `GET /api/v1/integrations/inbound-purchase-cards` and `GET /api/v1/integrations/inbound-purchase-cards/:purchaseCardId`.
- Auth: `x-api-key` (or Bearer) through `IntegrationApiGuard`; static key variable is `WAREHOUSE_INTEGRATION_API_KEY`, or registered API-client credentials (`x-client-id` + secret). Never expose keys to a browser.
- Required WHS runtime variables evidenced by source/example: `DATABASE_URL`, `PORT`, `NODE_ENV`, `CORS_ORIGINS`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`; integration secret as above. Actual values and Render URLs are unknown and deliberately omitted.
