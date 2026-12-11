# External Integration Boundary

This directory is the contract boundary for system-to-system interfaces. Third-party carrier, notification, payment, and OCR adapters remain out of scope here.

## Implemented ZAYROVI intake (development scope)

`POST /integrations/purchase-cards` accepts an integration-authenticated Purchase Card projection. Its DTO is in `crm/dto/purchase-card.dto.ts`; the receiver persists card lines and supplier parcel tracking, then returns a business ACK. `GET /inbound-purchase-cards` and `GET /inbound-purchase-cards/:purchaseCardId` expose the received projection to authorized WHS Admin Web users. It is not a physical receiving event and does not create inventory or mark goods received. Commercial order/payment/pricing remain in ZAYROVI. Payload excludes price and customer PII; the customer identifier is an opaque CRM reference. Destination warehouse must already exist and be active.

An identical Purchase Card ID and canonical payload returns `REPLAY`; a changed payload under the same ID returns a conflict. This is local development implementation only; it does not imply a deployed integration or production readiness.

### Error envelope

Every failure — from a guard, a validation pipe, or the receiver itself — comes back in one
shape, and it always carries a **stable machine-readable `code`**:

```json
{
  "statusCode": 409,
  "code": "PURCHASE_CARD_CONTENT_CONFLICT",
  "message": "This Purchase Card ID was already received with different content.",
  "error": "This Purchase Card ID was already received with different content.",
  "path": "/api/v1/integrations/purchase-cards",
  "timestamp": "2026-12-11T23:23:13.591Z"
}
```

Codes a sender must branch on (do not parse `message`):

| HTTP | `code` | Meaning for the sender |
|---|---|---|
| 400 | `UNSUPPORTED_CONTRACT_VERSION` | Header/body contract version unsupported or mismatched |
| 400 | `INTEGRATION_CORRELATION_MISMATCH` | `x-event-id` / `x-correlation-id` disagree with the payload |
| 400 | `IDEMPOTENCY_KEY_MISMATCH` | `Idempotency-Key` is not `card_<purchaseCardId>` |
| 404 | `DESTINATION_WAREHOUSE_NOT_FOUND` | Destination warehouse missing or inactive — fix the payload, do not retry |
| 409 | `PURCHASE_CARD_CONTENT_CONFLICT` | Same card id, different content — **stop and escalate**, never retry blindly |
| 401 | `UNAUTHORIZED` | Missing/incorrect `x-api-key` |
| 500 | `INTERNAL_ERROR` | Retry with backoff; alert WHS if persistent |

A successful response is not an unqualified "accepted": read `businessAck` (`ACCEPTED`) and
`outcome` (`CREATED` vs `REPLAY`). HTTP 2xx alone never means the goods arrived.

### Reproducing the end-to-end proof locally

```bash
cd backend && npx nest build && cd ..
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres?schema=public \
  node tools/http-proof-purchase-cards.mjs --boot
```

`--boot` starts the compiled API itself, waits for `/api/v1/system/health` to report
`database: up`, seeds `WHS-FR`/`WHS-TN`, then runs 34 assertions over real HTTP and real
database reads (including the availability read model under a real admin JWT). The script refuses databases that do not look disposable.

### Auth and environment

- `x-api-key` (or Bearer) is checked by `IntegrationApiGuard`. The static key is
  `WAREHOUSE_INTEGRATION_API_KEY`; registered API clients use `x-client-id` + secret.
  A key is never exposed to browser code.
- Global prefix `/api`, URI version `v1` — so the real routes are
  `POST /api/v1/integrations/purchase-cards` and
  `GET /api/v1/integrations/inbound-purchase-cards[/:purchaseCardId]`.
- Accepting a card means only that the logistics projection and its Expected Arrival /
  parcel rows are stored. It never marks goods as physically received and never creates
  inventory or a reservation.
- `GET /api/v1/inventory-reservations/availability?warehouseCode=..&skus=a,b` is the
  operator read model for stock (WP08). It is **not** part of the ZAYROVI contract and
  refuses an integration key: it requires an admin JWT with `inventory.view`. It reports
  `available`, `storedUnits`, `heldByReservation`, `assignedToOrder` and an `asOf` stamp,
  and its `available` count uses the exact predicate the reservation endpoint uses, so
  the two can never disagree.

## What WHS sends back (still open, WP07)

There is no outbound WHS→CRM channel yet. Milestones are only internal events today;
a durable outbox with a stable event envelope, dedupe and retry must be agreed with
ZAYROVI before implementation. Do not assume a receiver exists on the CRM side.

## Planned structure (future phases)

```
integrations/
├── shipping/           # carriers (DHL, UPS, ...) — later phase
├── crm/                # AYROVI CRM — later phase
├── notifications/      # email / WhatsApp — later phase
├── external-services/  # OCR (Google Vision), payments, ...
└── ...
```

## How an integration is meant to plug in

A future module should depend on an **interface** (e.g. `ShippingProvider`)
defined in the domain, and the concrete adapter lives here. This keeps
AYROVI Warehouse Core decoupled so it can be ported to any provider and any
host without rewriting the domain.

## Explicitly out of scope

- Outbound WHS→CRM milestone delivery (contract not agreed — WP07)
- Shipping / carrier providers (the `CarrierAdapter` seam returns NULLs by design)
- Google Vision / OCR
- WhatsApp / email providers
- Payment / deposit handling — ZAYROVI owns it; WHS must never create, adjust or roll
  back a payment (WP03)
- Customer identity: only an opaque `customerReference` is stored; no customer master,
  address or contact data enters WHS

See `docs/OPEN-DECISIONS.md` and `docs/integrations/whs-only-wp00-wp14-status-plan.md`.
