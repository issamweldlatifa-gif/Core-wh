import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { reservableUnitWhere } from './reservation-eligibility';

export interface SkuAvailability {
  sku: string;
  /** Units a reservation would actually be able to claim right now. */
  available: number;
  /** Stored units of this SKU that exist in the warehouse, reservable or not. */
  storedUnits: number;
  /** Of `storedUnits`, how many are held by a live reservation. */
  heldByReservation: number;
  /** Of `storedUnits`, how many are already assigned to a customer order. */
  assignedToOrder: number;
}

export interface WarehouseAvailability {
  warehouseCode: string;
  asOf: string;
  lines: SkuAvailability[];
}

/**
 * Read model for "can this order be fulfilled from here right now?".
 *
 * ZAYROVI needs to decide whether to send a reservation *before* sending one,
 * because the reservation endpoint fails atomically: one short SKU aborts the
 * whole request. Without a read model the only way to discover a shortfall is
 * to attempt a reservation and parse the failure, which turns a routine planning
 * question into a destructive retry loop.
 *
 * Honesty rules this read model follows:
 *  1. `available` counts units with exactly the predicate the reservation uses
 *     (`reservableUnitWhere`) — never an approximation.
 *  2. It is a snapshot, not a promise. `asOf` is returned so a caller can reason
 *     about staleness, and the reservation endpoint remains the only authority:
 *     a unit can be claimed by someone else between the read and the write.
 *  3. The breakdown is returned so a caller can distinguish "we never had it"
 *     from "someone else is holding it" without a second query.
 */
@Injectable()
export class AvailabilityService {
  constructor(private readonly prisma: PrismaService) {}

  async forSkus(warehouseCode: string, rawSkus: string[]): Promise<WarehouseAvailability> {
    const code = warehouseCode.trim().toUpperCase();
    const skus = [...new Set(rawSkus.map((s) => s.trim()).filter(Boolean))].sort();
    if (!code) {
      throw new NotFoundException({
        code: 'WAREHOUSE_NOT_FOUND',
        message: 'warehouseCode is required.',
      });
    }

    // Resolve the warehouse first: a report about a non-existent warehouse must
    // be a 404, never a table of zeroes that looks like "no stock".
    const warehouse = await this.prisma.warehouse.findUnique({
      where: { code },
      select: { id: true, code: true, status: true },
    });
    if (!warehouse) {
      throw new NotFoundException({
        code: 'WAREHOUSE_NOT_FOUND',
        message: `Warehouse ${code} does not exist.`,
      });
    }

    const lines: SkuAvailability[] = [];
    for (const sku of skus) {
      // One query per SKU keeps the predicate literally shared; the list is
      // capped at 200 SKUs by the DTO.
      const [available, storedUnits, heldByReservation, assignedToOrder] =
        await Promise.all([
          this.prisma.articleUnit.count({
            where: reservableUnitWhere(warehouse.id, sku),
          }),
          this.prisma.articleUnit.count({
            where: {
              sku,
              status: 'STORED',
              currentLocation: { zone: { warehouseId: warehouse.id } },
            },
          }),
          this.prisma.articleUnit.count({
            where: {
              sku,
              status: 'STORED',
              currentLocation: { zone: { warehouseId: warehouse.id } },
              reservationAllocations: { some: { status: 'HELD' } },
            },
          }),
          this.prisma.articleUnit.count({
            where: {
              sku,
              status: 'STORED',
              currentLocation: { zone: { warehouseId: warehouse.id } },
              orderId: { not: null },
            },
          }),
        ]);

      lines.push({
        sku,
        available,
        storedUnits,
        heldByReservation,
        assignedToOrder,
      });
    }

    return { warehouseCode: warehouse.code, asOf: new Date().toISOString(), lines };
  }
}
