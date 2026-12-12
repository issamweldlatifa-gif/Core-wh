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
- **Migrations HAVE now been applied — to a disposable local database only.** All 47 repo
  migrations were applied by `tools/db-proof-reservations.mjs` to a scratch
  PostgreSQL-compatible server (PGlite 0.6.3 / PostgreSQL 19.0 over the pg wire protocol,
  running at `127.0.0.1:5432`). No production database exists, is reachable, or was touched.
  No production settings were changed. A migration file in the worktree is still not proof
  of *deployment*.

## Evidence boundaries

- Unit/spec tests, Prisma schema validation/generation and Nest build are local evidence.
- **DB + live-HTTP evidence is now available locally** (see below), executed against a
  disposable database. It is real PostgreSQL-semantics evidence — actual `CREATE INDEX`,
  `CHECK`, `ON DELETE RESTRICT` and `SERIALIZABLE` behaviour — but it is *not* proof that
  the same migrations have been deployed anywhere, and it does not cover Render, TLS,
  multi-instance behaviour, or load.
- No Render service/origin or secrets are known from the workspace. No Render test was run.
- The sandbox cannot reach Prisma's binary CDN, so `libquery_engine-*.so.node` is a 0-byte
  stub. The API therefore runs Prisma's **real Rust query engine compiled to WebAssembly**
  (`query_engine_bg.wasm`) through `@prisma/adapter-pg`, opted in by
  `PRISMA_WASM_ENGINE=1` (see `backend/src/prisma/prisma.service.ts`). Normal deployments
  use the native library and need no flag; this is a sandbox harness, not a deployment
  recommendation.

## WHS-owned work packages

| WP | WHS responsibility | Status and next work |
|---|---|---|
| WP00 | Preserve WHS baseline, branch and existing physical warehouse systems. | Active branch and baseline recorded above; preserve local work and never replace existing modules. |
| WP01 | Implement WHS side of the versioned inbound contract: strict DTO, auth guard, header/body identity, stable ACK/errors and idempotent content handling. | Purchase Card v1 DTO/controller/receiver exists locally. Add executable cross-repo fixture parity and real HTTP auth/negative/ACK tests; CRM remains owner of the cross-system boundary. |
| WP02 | Receive fulfillment-group references without creating a second master Commerce Order. | WHS Purchase Card stores `masterOrderReference`/opaque customer reference; reservation schema stores `fulfillmentGroupRef`. Prove lineage in end-to-end projection and guard group isolation. |
| WP03 | No payment/deposit ownership. | WHS must not create, adjust or roll back a ZAYROVI payment/deposit. Accept only eligible dispatched Purchase Cards; ACK only warehouse projection state. |
| WP04 | Persist inbound Purchase Card → Expected Arrival + parcel/shipment/carton projections, without marking physical receipt or creating inventory. | Local implementation is included in `72eb4ad`: `schema.prisma`, DTO, controller, receiver service/specs and additive migrations. ACK includes projection and Expected Arrival identifiers. Prisma validate/generate/build and the Purchase Card specs passed locally; combined current targeted suite passed 152/152. **Now proven (2026-12-11) against disposable PostgreSQL:** all 47 migrations apply; an authenticated live HTTP send creates exactly one card + one Expected Arrival (`customerArrivalCardId = PURCHASE_CARD:<id>`) + one shipment per parcel + one line, verified by independent read-after-write. Remaining: carton-level projections, CRM-facing read model under a real admin JWT. |
| WP05 | WHS receiver idempotency and conflict semantics; report stable CREATED/REPLAY ACK and deterministic changed-content conflict. | **Proven live (2026-12-11):** identical replay returns `outcome: REPLAY` with row counts unchanged; changed content under the same card id returns `409 PURCHASE_CARD_CONTENT_CONFLICT` with nothing mutated; unknown warehouse returns `404` and persists nothing; header/body and idempotency-key mismatches return `400` with stable codes. Remaining: timeout-after-commit and concurrent double-delivery. |
| WP06 | Receiving, carton/parcel identity, barcode scans, discrepancies/photos and authorization. | Existing WHS implementation has extensive tests. Targeted run passed 152 tests across reservations, receiving, assignments, fulfillment and Purchase Card suites. Remaining: actual DB-backed partial/damage/short/overage and photo authorization, then durable CRM milestone delivery/read-after-write. |
| WP07 | Emit sanitized warehouse milestones to the CRM intermediary; WHS does not own customer timelines or customer notifications. | Receiving internal event behavior exists, but a durable outbound WHS→CRM event outbox/HTTP delivery path is not qualified. Define and version event envelope with ZAYROVI before implementation; add dedupe, retry and delivery audit. |
| WP08 | Own physical ledger and authoritative availability. ArticleUnits are per-piece physical records created during receiving/operational flows. | **Availability read model now exists.** `GET /api/v1/inventory-reservations/availability?warehouseCode=..&skus=a,b` returns per-SKU `available` / `storedUnits` / `heldByReservation` / `assignedToOrder` plus an `asOf` stamp. The critical property is enforced structurally: `reservableUnitWhere()` in `reservation-eligibility.ts` is the **single** predicate used by both the reservation's unit selection and the availability count, so the two cannot drift. Proven on real PostgreSQL: `available` counts exactly the claimable units, claiming exactly that many succeeds, and claiming one more is refused `23505`. Proven over HTTP with a real admin JWT (assertions inside the 34/34 run), including 404 for an unknown warehouse rather than a table of zeroes. Still open: read-freshness/consistency contract with ZAYROVI, reconciliation report, and per-location detail. |
| WP09 | Physical reservation/release/expiry against ArticleUnits; prevent oversell and preserve audit. | Initial Reservation module/schema/migration and pick-consumption guard are committed in `72eb4ad`. Tests cover create/replay, changed-content conflict, insufficient physical stock rollback, expiry and release. **Added in this session:** release-versus-pick race (a CONSUMED allocation is never freed by `release`, the audit records `consumedUnitsRetained`), expiry-vs-pick (an expired sweep never releases a consumed unit), and `FULFILLED_RESERVATION_CANNOT_RELEASE`. **Now proven against real PostgreSQL semantics (within the 20/20 set):** the partial unique index makes double-HELD impossible (`23505`), a RELEASED allocation frees the unit, RESTRICT prevents deleting an allocated unit or a warehouse holding reservations (`23001`), cascade scope is confined to the reservation's own lines, `CHECK (requested > 0)` holds, and a SERIALIZABLE competitor is refused so exactly one active holder remains. Still open: fulfil/partial completion against real PostgreSQL, serializable *retry* under load. Do not expose as ZAYROVI integration until an API contract is agreed. |
| WP10 | Pick/pack/outbound shipment/tracking owned by WHS, driven by authorized stock group references. | Existing fulfillment flows are present. The guard blocks using a held ArticleUnit without its matching reservation and consumes its allocation inside the pick transaction. **Added in this session:** `reservation-pick.spec.ts` (13 tests) covers allocation consumption (FULFILLED vs PARTIALLY_FULFILLED), refusal for an unrelated order/group, refusal when the supplied reservation does not hold the unit, expiry races, the mid-transaction hold loss, and the released-then-reusable path. **Fixed a real defect:** the pick used to fall back to the pre-flight allocation snapshot (`transactionalAllocation ?? activeAllocation`), so a hold released between the two reads still consumed a stale reservation. The in-transaction read is now authoritative. **Now proven against real PostgreSQL (extending the DB invariant set to 20/20):** a held unit is invisible to the availability predicate; the pick transaction consumes the allocation and moves the unit together; a consumed unit keeps exactly one active allocation; re-holding a consumed unit is refused `23505`; a failed pick rolls the whole thing back to `HELD` + `STORED`; and releasing the reservation afterwards leaves the allocation `CONSUMED`, so a release can never hide a completed pick. Still open: pick-short (partial quantity), pack/shipment/tracking, order/group isolation at DB level, and the full fulfilment flow under a live API. |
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
- `npx jest`: **36 suites / 383 tests passed** after adding
  `all-exceptions.filter.spec.ts` (6 tests) — see the error-envelope defect below.

### Real-database evidence (disposable PostgreSQL 19.0 via PGlite)

`tools/db-proof-reservations.mjs` — run against `127.0.0.1:5432`:

```
47/47 migrations applied
20/20 DB invariants hold
```

What those 11 assertions actually prove, in database terms:

| # | Assertion | Mechanism |
|---|---|---|
| 1 | All reservation/location tables exist after migrating | 47 real migration files applied in order |
| 2 | Fixture warehouse→zone→aisle→rack→level→location→ArticleUnit inserts | FK chain is satisfiable |
| 3 | A second `HELD` allocation on the same ArticleUnit is rejected (**oversell impossible**) | partial unique index `WHERE status IN ('HELD','CONSUMED')` → `23505` |
| 4 | A `RELEASED` allocation frees the unit for a new `HELD` | the same partial index stops applying |
| 5 | Deleting an allocated ArticleUnit is refused | `ON DELETE RESTRICT` → `23001` |
| 6 | Deleting a warehouse that has reservations is refused | `ON DELETE RESTRICT` → `23001` |
| 7 | Deleting a reservation cascades only to its own lines | `ON DELETE CASCADE` scope |
| 8 | `requested = 0` is rejected | `CHECK (requested > 0)` |
| 9 | A `SERIALIZABLE` writer commits its hold | real isolation level accepted |
| 10 | The competing writer is refused | `23505` (a `40001` serialization failure is equally acceptable) |
| 11 | Exactly one active holder remains for the raced unit | `COUNT(*) = 1` |
| 12 | `available` counts exactly the units the reservation predicate claims | shared predicate, verified in SQL — 2 free of 5 stored |
| 13 | Claiming exactly `available` units succeeds | no phantom shortfall |
| 14 | Claiming one unit more than `available` is refused | `23505` |
| 15 | A held unit is not visible as reservable | shared predicate |
| 16 | The pick consumes the allocation **and** moves the unit in one transaction | `CONSUMED` + `IN_CUSTOMER_BIN` + location cleared |
| 17 | A consumed unit keeps exactly one active allocation (no double-consume) | `COUNT(*) = 1` |
| 18 | Re-holding an already consumed unit is refused | `23505` |
| 19 | A failed pick rolls back to `HELD` and leaves the unit on the shelf | injection aborted with `22P02`; state reverted |
| 20 | Releasing the reservation leaves the consumed allocation `CONSUMED` | the release cannot hide a pick |

The script refuses to run against anything that does not look local/disposable
(`exit 3`), so it cannot be mis-pointed at a deployed database.

`tools/http-proof-purchase-cards.mjs` — boots the real compiled Nest app and drives it over
HTTP: **34/34 assertions passed**, repeatably (three consecutive runs, each with fresh card
identities). It seeds `WHS-FR`/`WHS-TN` itself, so it works after the DB proof resets the
schema. Coverage:

| # | Assertion | Result |
|---|---|---|
| 1 | Missing `x-api-key` → 401 | PASS |
| 2 | Wrong `x-api-key` → 401 | PASS |
| 3 | `Idempotency-Key` ≠ `card_<purchaseCardId>` → 400 `IDEMPOTENCY_KEY_MISMATCH` | PASS |
| 4 | `x-event-id` ≠ body `eventId` → 400 `INTEGRATION_CORRELATION_MISMATCH` | PASS |
| 5 | `x-correlation-id` ≠ body `correlationId` → 400 `INTEGRATION_CORRELATION_MISMATCH` | PASS |
| 6 | First send → HTTP 201, `businessAck: ACCEPTED`, `outcome: CREATED` | PASS |
| 7 | Exactly 1 `inbound_purchase_cards` row, 1 `expected_arrivals` row, 1 `warehouse_shipments` row, 1 line row | PASS |
| 8 | **Identical replay** → HTTP 201, `outcome: REPLAY`, and still exactly 1/1/1/1 rows | PASS |
| 9 | **Changed content, same card id** → HTTP 409 `PURCHASE_CARD_CONTENT_CONFLICT`, row counts unchanged | PASS |
| 10 | Unknown destination warehouse → HTTP 404 `DESTINATION_WAREHOUSE_NOT_FOUND`, no card row created | PASS |
| 11 | The integration key does **not** open the admin read model (`401/403`) | PASS |
| 12 | Availability: HTTP 200 for an authenticated admin | PASS |
| 13 | Availability: a SKU with no stock is reported as a zero row, not omitted | PASS |
| 14 | Availability: `available` = 3 of 4 stored (1 held, 1 unlocated, 1 not put away) | PASS |
| 15 | Availability: the breakdown (stored/held/assigned) explains the gap | PASS |
| 16 | Availability: `asOf` snapshot stamp present | PASS |
| 17 | Availability: unknown warehouse → 404 `WAREHOUSE_NOT_FOUND`, never zeroes | PASS |
| 18 | Availability: integration key refused — operator read model, not a ZAYROVI route | PASS |

**A defect this proof found and fixed.** `AllExceptionsFilter` rebuilt every error response as
`{statusCode, message, error, path, timestamp}` and silently discarded the handler's `code`.
So `409 PURCHASE_CARD_CONTENT_CONFLICT` and `404 DESTINATION_WAREHOUSE_NOT_FOUND` reached the
sender as English prose with no machine-readable discriminator — a real contract break for a
sender that must decide whether to retry, escalate, or fix the payload. The envelope now
carries a stable `code` (domain code when thrown, status-derived fallback otherwise), locked
down by 6 new tests.

Still NOT proven: Render/real-deployment behaviour, multi-instance concurrency, load,
outbound WHS→CRM event delivery, France→Tunisia transfer, and the full WP14 matrix.

## WHS execution order

1. ~~Finish WP09 + WP10 Reservation vertical slice: tests for allocation consumption by the matching order/group, release and expiry races, and proof an unrelated order cannot use held units. Inspect SQL migration and generated Prisma diff; never run production migration.~~
   **DONE (unit level, 2026-12-11).** `reservation-pick.spec.ts` (13 tests) + `reservations.service.spec.ts` (8 tests) prove allocation consumption by the matching group, rejection for any unrelated order/group, release-versus-pick, expiry-versus-pick and the released-then-reusable path. Mutation checks confirm each guard is load-bearing. Two defects were fixed: stale-snapshot fallback in `orderSortingAssign`, and `release` now reports `consumedUnitsRetained`. Still NOT proven: real PostgreSQL concurrency, serializable retry under load, and applied migrations.
2. ~~Complete WP04/WP05 receiver qualification with a disposable PostgreSQL test DB and real Nest HTTP. Capture exact inbound card, Expected Arrival, shipment/carton IDs, replay result and changed-content conflict from DB/read API.~~
   **DONE (2026-12-11).** `tools/http-proof-purchase-cards.mjs` boots the compiled API against disposable PostgreSQL and passes **34/34** assertions across auth, header contract, first delivery, identical replay, changed-content conflict, unknown warehouse, read-model isolation, and the WP08 availability read model (admin JWT, 404 for unknown warehouse, integration key refused). It found and fixed a genuine contract defect: the global exception filter was dropping the `code` field, so senders could not distinguish `PURCHASE_CARD_CONTENT_CONFLICT` from any other 409. Remaining inside this step: carton-level projections and CRM-facing read model under a real admin JWT.
3. Define WHS→CRM milestone contract (WP01/WP06/WP07) with stable event identity and sanitized fields; implement a durable WHS event outbox only after the contract is aligned.
4. Complete availability contract (WP08), then stock pick/pack/ship integration (WP10) and Hybrid (WP12).
   **WP08 first half DONE (2026-12-11).** The read model exists and is proven correct against the reservation predicate on real PostgreSQL (part of the 20/20 DB invariants, 34/34 HTTP assertions). Remaining before this item is closed: agreeing the read-freshness/consistency contract with ZAYROVI (how stale may `asOf` be, does a caller need an ETag/version), and a reconciliation report. The pick-guard state machine is now also proven there (within the same 20/20 set); pack/ship/tracking and Hybrid (WP12) remain untouched.
5. Add WHS transfer aggregate and France→Tunisia lifecycle (WP11) with exactly-once inventory receipt.
6. Finish security/ops gates (WP13) and full disposable end-to-end matrix (WP14).
7. Commit each WHS-owned unit only after its gates pass. Push only to the explicitly authorized WHS branch target; no merge or production actions.

## WHS API and environment facts

- Global API prefix: `/api`; URI versioning defaults to `/v1`.
- Purchase Card receiver: `POST /api/v1/integrations/purchase-cards`.
- Authorized Purchase Card read routes: `GET /api/v1/integrations/inbound-purchase-cards` and `GET /api/v1/integrations/inbound-purchase-cards/:purchaseCardId`.
- Auth: `x-api-key` (or Bearer) through `IntegrationApiGuard`; static key variable is `WAREHOUSE_INTEGRATION_API_KEY`, or registered API-client credentials (`x-client-id` + secret). Never expose keys to a browser.
- Required WHS runtime variables evidenced by source/example: `DATABASE_URL`, `PORT`, `NODE_ENV`, `CORS_ORIGINS`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`; integration secret as above. Actual values and Render URLs are unknown and deliberately omitted.
