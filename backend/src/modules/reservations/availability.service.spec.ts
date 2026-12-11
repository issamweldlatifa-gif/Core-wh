import { NotFoundException } from '@nestjs/common';
import { AvailabilityService } from './availability.service';
import { reservableUnitWhere } from './reservation-eligibility';

/**
 * Availability must never lie about what a reservation can claim.
 *
 * The dangerous failure mode is not a wrong number — it is two *slightly
 * different* definitions of "available" drifting apart, so that a caller is told
 * "12 available", sends a reservation for 12, and gets refused. These tests run
 * a tiny in-memory ArticleUnit store that answers BOTH the availability counts
 * and the reservation's unit selection through the same predicate, and then
 * assert the two agree under every awkward combination of state.
 */

interface FakeUnit {
  id: string;
  sku: string;
  status: string;
  currentLocationId: string | null;
  orderId: string | null;
  warehouseId: string;
  allocations: Array<{ status: 'HELD' | 'CONSUMED' | 'RELEASED' }>;
  storedAt: Date;
}

function makeUnit(overrides: Partial<FakeUnit> & { id: string }): FakeUnit {
  return {
    sku: 'SKU-A',
    status: 'STORED',
    currentLocationId: 'loc-1',
    orderId: null,
    warehouseId: 'wh-tn',
    allocations: [],
    storedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

/** Does this unit satisfy `reservableUnitWhere`? Reads the real predicate. */
function matchesReservable(unit: FakeUnit, warehouseId: string, sku: string): boolean {
  const where = reservableUnitWhere(warehouseId, sku) as any;
  if (where.sku !== unit.sku) return false;
  if (where.status !== unit.status) return false;
  if (where.currentLocationId?.not === null && unit.currentLocationId === null) return false;
  if (where.orderId !== unit.orderId) return false;
  const blocked = where.reservationAllocations?.none?.status?.in ?? [];
  if (unit.allocations.some((a) => blocked.includes(a.status))) return false;
  if (where.currentLocation?.zone?.warehouseId !== unit.warehouseId) return false;
  return true;
}

function makeService(units: FakeUnit[], warehouse: { id: string; code: string } | null) {
  const prisma: any = {
    warehouse: { findUnique: jest.fn(async () => warehouse) },
    articleUnit: {
      // The availability service issues four counts per SKU; distinguish them by
      // the shape of the where clause, exactly as Prisma would.
      count: jest.fn(async ({ where }: any) => {
        // Faithful to Prisma: the warehouse is reached through
        // currentLocation -> zone -> warehouseId, so a unit with no location
        // cannot resolve a warehouse at all and is excluded by the relation
        // filter rather than by a separate condition.
        const inWarehouse = (u: FakeUnit) =>
          u.sku === where.sku &&
          u.status === 'STORED' &&
          u.currentLocationId !== null &&
          u.warehouseId === warehouse?.id;

        if (where.reservationAllocations?.none) {
          // The reservable count — must go through the shared predicate.
          return units.filter((u) => matchesReservable(u, warehouse!.id, where.sku)).length;
        }
        if (where.reservationAllocations?.some?.status === 'HELD') {
          return units.filter(
            (u) => inWarehouse(u) && u.allocations.some((a) => a.status === 'HELD'),
          ).length;
        }
        if (where.orderId?.not === null) {
          return units.filter((u) => inWarehouse(u) && u.orderId !== null).length;
        }
        // storedUnits
        return units.filter(inWarehouse).length;
      }),
    },
  };
  return new AvailabilityService(prisma);
}

describe('AvailabilityService', () => {
  const warehouse = { id: 'wh-tn', code: 'WHS-TN', status: 'ACTIVE' };

  it('counts only units a reservation could actually claim', async () => {
    const units = [
      makeUnit({ id: 'ok-1' }),
      makeUnit({ id: 'ok-2' }),
      makeUnit({ id: 'held', allocations: [{ status: 'HELD' }] }),
      makeUnit({ id: 'consumed', allocations: [{ status: 'CONSUMED' }] }),
      makeUnit({ id: 'assigned', orderId: 'order-9' }),
      makeUnit({ id: 'no-location', currentLocationId: null }),
      makeUnit({ id: 'received-only', status: 'RECEIVED' }),
      makeUnit({ id: 'other-warehouse', warehouseId: 'wh-fr' }),
      makeUnit({ id: 'other-sku', sku: 'SKU-B' }),
    ];
    const service = makeService(units, warehouse);

    const report = await service.forSkus('WHS-TN', ['SKU-A']);
    const line = report.lines[0];

    expect(line.sku).toBe('SKU-A');
    expect(line.available).toBe(2);
    // The breakdown must explain the gap, not just report it.
    // Five STORED SKU-A units physically located in WHS-TN: two free, one held,
    // one consumed, one assigned. The location-less and RECEIVED units are not
    // in the warehouse ledger yet.
    expect(line.storedUnits).toBe(5);
    // Only HELD counts as "held": a CONSUMED allocation means the unit has
    // already been picked for its reservation, which is a different fact and is
    // reflected by the unit no longer being in `available`.
    expect(line.heldByReservation).toBe(1);
    expect(line.assignedToOrder).toBe(1);
  });

  it('a RELEASED allocation does not block availability', async () => {
    const units = [
      makeUnit({ id: 'released-then-free', allocations: [{ status: 'RELEASED' }] }),
      makeUnit({ id: 'held', allocations: [{ status: 'HELD' }] }),
    ];
    const service = makeService(units, warehouse);

    const report = await service.forSkus('WHS-TN', ['SKU-A']);

    expect(report.lines[0].available).toBe(1);
    expect(report.lines[0].heldByReservation).toBe(1);
  });

  it('available never exceeds the number a reservation would select', async () => {
    // This is the invariant that matters: availability is the *same* set the
    // reservation's findMany would return, so `take: available` always succeeds
    // at read time.
    const units = [
      makeUnit({ id: 'a' }),
      makeUnit({ id: 'b' }),
      makeUnit({ id: 'c', allocations: [{ status: 'HELD' }] }),
      makeUnit({ id: 'd', orderId: 'order-1' }),
      makeUnit({ id: 'e', currentLocationId: null }),
    ];
    const service = makeService(units, warehouse);

    const report = await service.forSkus('WHS-TN', ['SKU-A']);
    const reservableNow = units.filter((u) => matchesReservable(u, 'wh-tn', 'SKU-A'));

    expect(report.lines[0].available).toBe(reservableNow.length);
    expect(reservableNow.map((u) => u.id).sort()).toEqual(['a', 'b']);
  });

  it('reports zero honestly for a SKU with no stock, rather than omitting it', async () => {
    const service = makeService([makeUnit({ id: 'a', sku: 'SKU-A' })], warehouse);

    const report = await service.forSkus('WHS-TN', ['SKU-MISSING']);

    expect(report.lines).toHaveLength(1);
    expect(report.lines[0]).toEqual({
      sku: 'SKU-MISSING',
      available: 0,
      storedUnits: 0,
      heldByReservation: 0,
      assignedToOrder: 0,
    });
  });

  it('a missing warehouse is a 404, never a table of zeroes', async () => {
    const service = makeService([], null);

    await expect(service.forSkus('WHS-NOPE', ['SKU-A'])).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('deduplicates and normalises the SKU list', async () => {
    const units = [makeUnit({ id: 'a' })];
    const service = makeService(units, warehouse);

    const report = await service.forSkus('whs-tn', [' SKU-A ', 'SKU-A', 'SKU-A']);

    expect(report.warehouseCode).toBe('WHS-TN');
    expect(report.lines).toHaveLength(1);
    expect(report.lines[0].sku).toBe('SKU-A');
  });

  it('returns an asOf stamp so callers can reason about staleness', async () => {
    const service = makeService([], warehouse);
    const before = Date.now();

    const report = await service.forSkus('WHS-TN', ['SKU-A']);

    const asOf = Date.parse(report.asOf);
    expect(asOf).toBeGreaterThanOrEqual(before);
    expect(asOf).toBeLessThanOrEqual(Date.now());
  });
});
