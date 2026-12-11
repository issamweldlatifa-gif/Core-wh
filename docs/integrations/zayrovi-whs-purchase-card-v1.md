# ZAYROVI → WHS Purchase Card contract v1.0

**Direction:** ZAYROVI CRM/Commerce → WHS integration receiver. ZAYROVI remains owner of the commercial order and Purchase Card; WHS stores a logistics projection only. CRM is the intermediary for customer-facing updates.

## Request

- `POST /api/v1/integrations/purchase-cards`
- Auth: server-side `x-api-key`; never expose the key to client/browser code.
- Headers: `Content-Type: application/json`; `X-Contract-Version: 1.0`; `X-Event-ID` (same value as body `eventId`); `X-Correlation-ID` (same value as body `correlationId`); `Idempotency-Key: card_<purchaseCardId>`.
- Event identity is stable for a Purchase Card: `purchase-card:<purchaseCardId>:v1`. Correlation identity links it to the master order: `order:<ZAYROVI order id>`.
- Required envelope: `contractVersion`, `eventId`, `correlationId`, `sourceSystem=ZAYROVI_CRM`, `occurredAt` (ISO-8601 UTC).
- Required business data: `purchaseCardId`, `masterOrderReference`, opaque CRM `customerReference`, destination warehouse code, source lane, one or more line records, optional parcel records.
- Line identity uses stable `lineReference`; preserve SKU/variant/color/size/ordered quantity and source product reference. Parcel identity uses `parcelCode`; preserve carrier/tracking data and destination code.
- Prohibited: customer name/contact/address, payment credentials, purchase/deposit amounts or prices.

## ACK and errors

A successful business ACK is an HTTP-success response with `businessAck=ACCEPTED`, matching `purchaseCardId`, `outcome=CREATED|REPLAY`, and non-empty `warehouseProjectionId`, `expectedArrivalId`, and `expectedArrivalCode`. A mismatch or missing projection identity is not success even if HTTP is 2xx. Identical replay returns the existing projection; the same Purchase Card ID with changed content is a conflict. Expected Arrival identifiers do not mean goods are physically received or stocked.

Receiver error codes include unsupported contract version, correlation mismatch, destination warehouse not found, changed-content conflict, and incomplete projection requiring operator recovery. Sender persists attempts, stable event/correlation IDs and contract version. Network and transient HTTP failures use bounded exponential backoff (30 seconds initial, capped at one hour, eight automatic attempts); permanent 4xx/business-ACK failures are dead-lettered for operator review. Missing WHS configuration is held without spinning and is made due when the authorized warehouse configuration is corrected. No payment rollback occurs because of dispatch failure.

## State and ownership

WHS acceptance means only: inbound Purchase Card and associated Expected Arrival/parcel projection are persisted. Physical receiving, damage/shortage, inventory, reservation, transfer and customer milestone are later WHS-owned events. WHS must not create a parallel customer CRM, Commerce Order, Checkout, payment/deposit ledger or duplicate physical inventory authority. Cross-system live HTTP and DB read-after-write evidence remain required before claiming journey completion.
