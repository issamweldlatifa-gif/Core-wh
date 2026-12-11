-- Reservation layer over already received, physically stored ArticleUnits.
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'INVENTORY_RESERVED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'INVENTORY_RESERVATION_RELEASED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'INVENTORY_RESERVATION_CONSUMED';
-- Additive only: no existing inventory, order, or receiving rows are rewritten.
CREATE TYPE "InventoryReservationStatus" AS ENUM ('RESERVED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'RELEASED', 'EXPIRED');
CREATE TYPE "InventoryReservationAllocationStatus" AS ENUM ('HELD', 'CONSUMED', 'RELEASED');

CREATE TABLE "inventory_reservations" (
  "id" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "masterOrderReference" TEXT NOT NULL,
  "fulfillmentGroupRef" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "status" "InventoryReservationStatus" NOT NULL DEFAULT 'RESERVED',
  "expiresAt" TIMESTAMP(3),
  "releasedAt" TIMESTAMP(3),
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "inventory_reservations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "inventory_reservations_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "inventory_reservations_idempotencyKey_key" ON "inventory_reservations"("idempotencyKey");
CREATE INDEX "inventory_reservations_masterOrderReference_fulfillmentGroupRef_idx" ON "inventory_reservations"("masterOrderReference", "fulfillmentGroupRef");
CREATE INDEX "inventory_reservations_warehouseId_status_expiresAt_idx" ON "inventory_reservations"("warehouseId", "status", "expiresAt");

CREATE TABLE "inventory_reservation_lines" (
  "id" TEXT NOT NULL,
  "reservationId" TEXT NOT NULL,
  "sku" TEXT NOT NULL,
  "requested" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "inventory_reservation_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "inventory_reservation_lines_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "inventory_reservations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "inventory_reservation_lines_requested_check" CHECK ("requested" > 0)
);
CREATE UNIQUE INDEX "inventory_reservation_lines_reservationId_sku_key" ON "inventory_reservation_lines"("reservationId", "sku");
CREATE INDEX "inventory_reservation_lines_sku_idx" ON "inventory_reservation_lines"("sku");

CREATE TABLE "inventory_reservation_allocations" (
  "id" TEXT NOT NULL,
  "lineId" TEXT NOT NULL,
  "articleUnitId" TEXT NOT NULL,
  "status" "InventoryReservationAllocationStatus" NOT NULL DEFAULT 'HELD',
  "releasedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "inventory_reservation_allocations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "inventory_reservation_allocations_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "inventory_reservation_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "inventory_reservation_allocations_articleUnitId_fkey" FOREIGN KEY ("articleUnitId") REFERENCES "article_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
-- Only held or consumed units are unavailable for a new reservation. Released allocations remain auditable.
CREATE UNIQUE INDEX "inventory_reservation_allocations_active_article_unit_key"
  ON "inventory_reservation_allocations"("articleUnitId") WHERE "status" IN ('HELD', 'CONSUMED');
CREATE INDEX "inventory_reservation_allocations_articleUnitId_status_idx" ON "inventory_reservation_allocations"("articleUnitId", "status");
CREATE INDEX "inventory_reservation_allocations_lineId_status_idx" ON "inventory_reservation_allocations"("lineId", "status");
