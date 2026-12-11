ALTER TYPE "AuditAction" ADD VALUE 'PURCHASE_CARD_RECEIVED';

CREATE TABLE "inbound_purchase_cards" (
    "id" TEXT NOT NULL,
    "purchaseCardId" TEXT NOT NULL,
    "masterOrderReference" TEXT NOT NULL,
    "customerReference" TEXT NOT NULL,
    "destinationWarehouseId" TEXT NOT NULL,
    "sourceLane" TEXT NOT NULL,
    "supplierName" TEXT,
    "supplierUrl" TEXT,
    "contentHash" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACCEPTED',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "inbound_purchase_cards_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "inbound_purchase_cards_purchaseCardId_key" ON "inbound_purchase_cards"("purchaseCardId");
CREATE INDEX "inbound_purchase_cards_masterOrderReference_idx" ON "inbound_purchase_cards"("masterOrderReference");
CREATE INDEX "inbound_purchase_cards_customerReference_idx" ON "inbound_purchase_cards"("customerReference");
CREATE INDEX "inbound_purchase_cards_destinationWarehouseId_receivedAt_idx" ON "inbound_purchase_cards"("destinationWarehouseId", "receivedAt");
ALTER TABLE "inbound_purchase_cards" ADD CONSTRAINT "inbound_purchase_cards_destinationWarehouseId_fkey" FOREIGN KEY ("destinationWarehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "inbound_purchase_card_lines" (
    "id" TEXT NOT NULL,
    "inboundPurchaseCardId" TEXT NOT NULL,
    "lineReference" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "sku" TEXT,
    "productReference" TEXT,
    "variant" TEXT,
    "color" TEXT,
    "size" TEXT,
    "orderedQuantity" INTEGER NOT NULL,
    CONSTRAINT "inbound_purchase_card_lines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "inbound_purchase_card_lines_inboundPurchaseCardId_lineRefer_key" ON "inbound_purchase_card_lines"("inboundPurchaseCardId", "lineReference");
CREATE INDEX "inbound_purchase_card_lines_sku_idx" ON "inbound_purchase_card_lines"("sku");
ALTER TABLE "inbound_purchase_card_lines" ADD CONSTRAINT "inbound_purchase_card_lines_inboundPurchaseCardId_fkey" FOREIGN KEY ("inboundPurchaseCardId") REFERENCES "inbound_purchase_cards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "inbound_purchase_card_parcels" (
    "id" TEXT NOT NULL,
    "inboundPurchaseCardId" TEXT NOT NULL,
    "parcelCode" TEXT NOT NULL,
    "carrier" TEXT,
    "trackingNumber" TEXT,
    "trackingUrl" TEXT,
    "status" TEXT,
    "warehouseCode" TEXT,
    "shippedAt" TIMESTAMP(3),
    CONSTRAINT "inbound_purchase_card_parcels_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "inbound_purchase_card_parcels_trackingNumber_idx" ON "inbound_purchase_card_parcels"("trackingNumber");
CREATE UNIQUE INDEX "inbound_purchase_card_parcels_inboundPurchaseCardId_parcelC_key" ON "inbound_purchase_card_parcels"("inboundPurchaseCardId", "parcelCode");
ALTER TABLE "inbound_purchase_card_parcels" ADD CONSTRAINT "inbound_purchase_card_parcels_inboundPurchaseCardId_fkey" FOREIGN KEY ("inboundPurchaseCardId") REFERENCES "inbound_purchase_cards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
