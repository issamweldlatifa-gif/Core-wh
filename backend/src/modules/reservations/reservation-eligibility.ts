import { Prisma } from '@prisma/client';

/**
 * The single definition of "a unit that can be reserved".
 *
 * This predicate is load-bearing: it is what `ReservationsService.create` uses
 * to pick units, and what the availability endpoint counts. If availability were
 * computed with a slightly different predicate — say, "every STORED unit" — the
 * two would disagree, and a caller would be told stock exists and then be
 * refused on the very next call. Keeping them literally the same object makes
 * that class of bug impossible.
 *
 * A unit is eligible when ALL of the following hold:
 *  - it is `STORED` (physically put away, not merely received);
 *  - it has a location (an unstored unit is not in a pickable slot);
 *  - it is not already committed to a customer order (`orderId` is null);
 *  - no allocation holds or consumed it (`HELD` / `CONSUMED`) — a `RELEASED`
 *    allocation does not block reuse, which is exactly why the partial unique
 *    index only covers `HELD`/`CONSUMED`;
 *  - its location belongs to a zone of the requested warehouse.
 *
 * Note the ordering rule lives with the caller (`storedAt` asc, then `createdAt`,
 * then `id`): oldest stock first, deterministic, never random.
 */
export function reservableUnitWhere(
  warehouseId: string,
  sku: string,
): Prisma.ArticleUnitWhereInput {
  return {
    sku,
    status: 'STORED',
    currentLocationId: { not: null },
    orderId: null,
    reservationAllocations: { none: { status: { in: ['HELD', 'CONSUMED'] } } },
    currentLocation: { zone: { warehouseId } },
  };
}

/** Shortest-first allocation order shared by reservation and availability. */
export const RESERVABLE_UNIT_ORDER: Prisma.ArticleUnitOrderByWithRelationInput[] = [
  { storedAt: 'asc' },
  { createdAt: 'asc' },
  { id: 'asc' },
];
