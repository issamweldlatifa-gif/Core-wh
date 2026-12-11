ALTER TYPE "ExpectedArrivalSource" ADD VALUE 'ZAYROVI_PURCHASE_CARD';

ALTER TABLE "inbound_purchase_cards"
  ADD COLUMN "contractVersion" TEXT NOT NULL DEFAULT '1.0',
  ADD COLUMN "eventId" TEXT,
  ADD COLUMN "correlationId" TEXT,
  ADD COLUMN "sourceSystem" TEXT NOT NULL DEFAULT 'ZAYROVI_CRM',
  ADD COLUMN "occurredAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "inbound_purchase_cards_eventId_key" ON "inbound_purchase_cards"("eventId");
