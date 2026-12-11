# External Integration Boundary

This directory is the contract boundary for system-to-system interfaces. Third-party carrier, notification, payment, and OCR adapters remain out of scope here.

## Implemented ZAYROVI intake (development scope)

`POST /integrations/purchase-cards` accepts an integration-authenticated Purchase Card projection. Its DTO is in `crm/dto/purchase-card.dto.ts`; the receiver persists card lines and supplier parcel tracking, then returns a business ACK. `GET /inbound-purchase-cards` and `GET /inbound-purchase-cards/:purchaseCardId` expose the received projection to authorized WHS Admin Web users. It is not a physical receiving event and does not create inventory or mark goods received. Commercial order/payment/pricing remain in ZAYROVI. Payload excludes price and customer PII; the customer identifier is an opaque CRM reference. Destination warehouse must already exist and be active.

An identical Purchase Card ID and canonical payload returns `REPLAY`; a changed payload under the same ID returns a conflict. This is local development implementation only; it does not imply a deployed integration or production readiness.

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

## Explicitly out of scope for Phase 0

- CRM integration
- Shipping / carrier providers
- Google Vision / OCR
- WhatsApp / email providers
- Payment providers
- Any external API

These are NOT implemented. See `docs/OPEN-DECISIONS.md`.
