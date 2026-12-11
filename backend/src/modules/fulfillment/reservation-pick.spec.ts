import { ConflictException } from '@nestjs/common';
import { FulfillmentService } from './fulfillment.service';

/**
 * WP10 — RESERVATION-AWARE PICK (first item of the documented
 * «WHS execution order» in docs/integrations/whs-only-wp00-wp14-status-plan.md).
 *
 * The service already carried the reservation guard inside orderSortingAssign,
 * but nothing executed it. These tests pin the three behaviours the status
 * document lists as still unproven:
 *
 *   1. the matching reservation's allocation is CONSUMED inside the pick
 *      transaction and the reservation reaches PARTIALLY_FULFILLED/FULFILLED;
 *   2. an UNRELATED order cannot pick a unit held by another fulfillment group;
 *   3. release/expiry racing a pick leaves the units reusable and the pick
 *      refused — a released or expired hold is never silently consumed.
 *
 * The Prisma client is an in-memory double: the point here is the branch
 * matrix and the transactional state transitions, not PostgreSQL itself
 * (DB-backed concurrency stays an open WP09/WP14 gate — never claimed here).
 */

type Alloc = { id: string; lineId: string; articleUnitId: string; status: string; releasedAt?: Date | null };
type Reservation = {
  id: string;
  masterOrderReference: string;
  fulfillmentGroupRef: string;
  status: string;
  expiresAt: Date | null;
  lines: Array<{ id: string; reservationId: string; sku: string; requested: number }>;
};

const NOW = new Date('2026-12-11T12:00:00Z');
const FUTURE = new Date('2026-12-11T13:00:00Z');
const PAST = new Date('2026-12-11T11:00:00Z');

function buildState() {
  return {
    order: {
      id: 'order-1',
      externalOrderReference: 'ORDER-1',
      externalCustomerReference: 'CUSTOMER-1',
      status: 'OPEN',
    },
    bin: {
      id: 'bin-1',
      code: 'BIN-000001',
      type: 'CUSTOMER',
      status: 'ACTIVE',
      qrValue: null as string | null,
      orderId: 'order-1',
    },
    orderItem: {
      id: 'item-1',
      orderId: 'order-1',
      status: 'OPEN',
      requestedQuantity: 2,
      product: { externalProductCode: 'SKU-A', name: 'Product A' },
    },
    article: {
      id: 'article-1',
      code: 'ART-00000001',
      sku: 'SKU-A',
      status: 'STORED',
      orderId: null as string | null,
      orderItemId: null as string | null,
      containerId: null as string | null,
      currentLocationId: 'loc-1' as string | null,
    },
    reservations: [] as Reservation[],
    allocations: [] as Alloc[],
    audits: [] as Array<{ action: string; metadata: any }>,
  };
}

/**
 * The smallest Prisma surface orderSortingAssign touches. Every write goes
 * through the transaction client so a thrown ConflictException rolls the
 * in-memory state back exactly like PostgreSQL would.
 */
function buildPrisma(state: ReturnType<typeof buildState>) {
  const snapshot = () => JSON.parse(JSON.stringify({ state })).state;
  const restore = (s: any) => Object.assign(state, s);

  const tx: any = {
    inventoryReservationAllocation: {
      findFirst: jest.fn(async ({ where }: any) => {
        const row = state.allocations.find(
          (a) => a.articleUnitId === where.articleUnitId && a.status === where.status,
        );
        if (!row) return null;
        const line = state.reservations
          .flatMap((r) => r.lines)
          .find((l) => l.id === row.lineId);
        const reservation = state.reservations.find((r) => r.id === line?.reservationId);
        return { ...row, line: { ...line, reservation } };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = state.allocations.find((a) => a.id === where.id && a.status === where.status);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      count: jest.fn(async ({ where }: any) => {
        const line = state.reservations
          .flatMap((r) => r.lines)
          .find((l) => l.id === where.line.lineId);
        const reservationId = where.line.reservationId ?? line?.reservationId;
        const lineIds = state.reservations
          .filter((r) => r.id === reservationId)
          .flatMap((r) => r.lines.map((l) => l.id));
        return state.allocations.filter(
          (a) => lineIds.includes(a.lineId) && a.status === where.status,
        ).length;
      }),
    },
    inventoryReservation: {
      update: jest.fn(async ({ where, data }: any) => {
        const row = state.reservations.find((r) => r.id === where.id);
        if (row) Object.assign(row, data);
        return row;
      }),
    },
    articleUnit: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = state.article;
        const matches =
          row.id === where.id &&
          row.status === where.status &&
          row.orderId === where.orderId;
        if (!matches) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      count: jest.fn(async ({ where }: any) => {
        const statuses: string[] = where.status?.in ?? [];
        return statuses.includes(state.article.status) &&
          state.article.orderItemId === where.orderItemId
          ? 1
          : 0;
      }),
    },
    orderItem: { findMany: jest.fn(async () => [state.orderItem]) },
    operationalContainer: {
      update: jest.fn(async ({ where, data }: any) => {
        if (where.id === state.bin.id) Object.assign(state.bin, data);
        return state.bin;
      }),
    },
    auditLog: {
      create: jest.fn(async ({ data }: any) => {
        state.audits.push({ action: data.action, metadata: data.metadata });
        return { id: `audit-${state.audits.length}` };
      }),
    },
  };

  const prisma: any = {
    articleUnit: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.code === state.article.code ? { ...state.article } : null,
      ),
      count: jest.fn(async ({ where }: any) => {
        // checkOrderCompleteness counts binned/packed/shipped units per line.
        const statuses: string[] = where.status?.in ?? [];
        return statuses.includes(state.article.status) && state.article.orderItemId === where.orderItemId
          ? 1
          : 0;
      }),
    },
    operationalContainer: {
      findUnique: jest.fn(async () => ({
        ...state.bin,
        order: {
          id: state.order.id,
          externalOrderReference: state.order.externalOrderReference,
          externalCustomerReference: state.order.externalCustomerReference,
          status: state.order.status,
          items: [state.orderItem],
        },
      })),
    },
    orderItem: { findMany: jest.fn(async () => [state.orderItem]) },
    warehouseOrder: { findUnique: jest.fn(async () => state.order) },
    inventoryReservationAllocation: {
      findMany: jest.fn(async ({ where }: any) => {
        const rows = state.allocations.filter(
          (a) => a.articleUnitId === where.articleUnitId && a.status === where.status,
        );
        return rows.map((row) => {
          const line = state.reservations.flatMap((r) => r.lines).find((l) => l.id === row.lineId);
          const reservation = state.reservations.find((r) => r.id === line?.reservationId);
          return { ...row, line: { ...line, reservation } };
        });
      }),
    },
    $transaction: jest.fn(async (fn: any) => {
      const before = snapshot();
      try {
        return await fn(tx);
      } catch (error) {
        restore(before);
        throw error;
      }
    }),
    __tx: tx,
    __snapshot: snapshot,
  };

  return prisma;
}

function buildService(prisma: any, state: ReturnType<typeof buildState>) {
  return new FulfillmentService(
    prisma,
    {
      log: jest.fn(async (input: any, txClient?: any) => {
        if (txClient) return txClient.auditLog.create({ data: input });
        state.audits.push({ action: input.action, metadata: input.metadata });
        return { id: `audit-${state.audits.length}` };
      }),
    } as any,
    { resolveDestination: jest.fn() } as any,
    { emit: jest.fn() } as any,
    { assertOperationalAccess: jest.fn(async () => undefined) } as any,
    { onBinReady: jest.fn(async () => undefined), onPacked: jest.fn(async () => undefined) } as any,
  );
}

function seedReservation(
  state: ReturnType<typeof buildState>,
  overrides: Partial<Reservation> & { allocationStatus?: string; articleUnitId?: string } = {},
) {
  const { allocationStatus = 'HELD', articleUnitId = 'article-1', ...rest } = overrides;
  const reservation: Reservation = {
    id: 'res-1',
    masterOrderReference: 'ORDER-1',
    fulfillmentGroupRef: 'FG-STOCK-1',
    status: 'RESERVED',
    expiresAt: null,
    lines: [{ id: 'line-1', reservationId: 'res-1', sku: 'SKU-A', requested: 2 }],
    ...rest,
  };
  state.reservations.push(reservation);
  state.allocations.push({
    id: 'alloc-1',
    lineId: 'line-1',
    articleUnitId,
    status: allocationStatus,
  });
  return reservation;
}

describe('FulfillmentService — reservation-aware pick (WP10)', () => {
  let state: ReturnType<typeof buildState>;
  let prisma: any;
  let service: FulfillmentService;
  const actor = { id: 'worker-1', ip: '10.0.0.1' };

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    state = buildState();
    prisma = buildPrisma(state);
    service = buildService(prisma, state);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // ------------------------------------------------------------------
  // 1. the matching allocation is consumed inside the pick transaction
  // ------------------------------------------------------------------

  it('consumes the matching reservation allocation and marks the reservation FULFILLED', async () => {
    seedReservation(state);

    const result = await service.orderSortingAssign(
      { articleCode: 'ART-00000001', containerCode: 'BIN-000001', reservationId: 'res-1' },
      actor,
    );

    expect(result.flash.kind).toBeDefined();
    expect(state.article.status).toBe('IN_CUSTOMER_BIN');
    expect(state.article.orderId).toBe('order-1');
    expect(state.article.orderItemId).toBe('item-1');
    expect(state.allocations[0].status).toBe('CONSUMED');
    expect(state.reservations[0].status).toBe('FULFILLED');
    expect(
      state.audits.filter((a) => a.action === 'INVENTORY_RESERVATION_CONSUMED'),
    ).toHaveLength(1);
    expect(state.audits.some((a) => a.action === 'ITEM_PICKED')).toBe(true);
  });

  it('leaves the reservation PARTIALLY_FULFILLED while held units remain', async () => {
    const reservation = seedReservation(state);
    reservation.lines[0].requested = 2;
    state.allocations.push({
      id: 'alloc-2',
      lineId: 'line-1',
      articleUnitId: 'article-2',
      status: 'HELD',
    });

    await service.orderSortingAssign(
      { articleCode: 'ART-00000001', containerCode: 'BIN-000001', reservationId: 'res-1' },
      actor,
    );

    const consumed = state.allocations.find((a) => a.id === 'alloc-1');
    const stillHeld = state.allocations.find((a) => a.id === 'alloc-2');
    expect(consumed?.status).toBe('CONSUMED');
    expect(stillHeld?.status).toBe('HELD');
    expect(state.reservations[0].status).toBe('PARTIALLY_FULFILLED');
  });

  // ------------------------------------------------------------------
  // 2. an unrelated order/group can never pick a held unit
  // ------------------------------------------------------------------

  it('refuses a pick when the article is held for another fulfillment group', async () => {
    seedReservation(state, { masterOrderReference: 'ORDER-OTHER' });

    await expect(
      service.orderSortingAssign(
        { articleCode: 'ART-00000001', containerCode: 'BIN-000001' },
        actor,
      ),
    ).rejects.toMatchObject({
      response: { message: 'Article is reserved for another fulfillment group; use its matching reservation.' },
    });
    expect(state.article.status).toBe('STORED');
    expect(state.allocations[0].status).toBe('HELD');
    expect(state.reservations[0].status).toBe('RESERVED');
  });

  it('refuses a pick when the hold belongs to a different reservation of the same order', async () => {
    seedReservation(state);

    await expect(
      service.orderSortingAssign(
        { articleCode: 'ART-00000001', containerCode: 'BIN-000001', reservationId: 'res-other' },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(state.allocations[0].status).toBe('HELD');
  });

  it('refuses a pick when the supplied reservation does not hold this article at all', async () => {
    // No allocation exists: the caller claims a reservation it does not own.
    await expect(
      service.orderSortingAssign(
        { articleCode: 'ART-00000001', containerCode: 'BIN-000001', reservationId: 'res-1' },
        actor,
      ),
    ).rejects.toMatchObject({ response: { message: 'Reservation does not hold this article.' } });
    expect(state.article.status).toBe('STORED');
  });

  it('refuses a pick when the hold disappears exactly inside the transaction', async () => {
    // The pre-flight read sees the hold, so the request gets past the first
    // guard. Inside the transaction the allocation is gone (released or taken
    // by another product between the two reads). The second guard must refuse:
    // without it, an unreserved unit would be picked on a caller-supplied
    // reservation id that no longer holds anything.
    seedReservation(state);
    const heldRow = {
      id: 'alloc-1',
      lineId: 'line-1',
      articleUnitId: 'article-1',
      status: 'HELD',
      line: { ...state.reservations[0].lines[0], reservation: state.reservations[0] },
    };
    prisma.inventoryReservationAllocation.findMany.mockImplementationOnce(async () => [heldRow]);
    prisma.__tx.inventoryReservationAllocation.findFirst.mockResolvedValueOnce(null);

    await expect(
      service.orderSortingAssign(
        { articleCode: 'ART-00000001', containerCode: 'BIN-000001', reservationId: 'res-1' },
        actor,
      ),
    ).rejects.toMatchObject({ response: { message: 'Reservation no longer holds this article.' } });
    expect(state.article.status).toBe('STORED');
    expect(state.article.orderId).toBeNull();
    expect(state.allocations[0].status).toBe('HELD');
  });

  // ------------------------------------------------------------------
  // 3. release / expiry racing the pick
  // ------------------------------------------------------------------

  it('refuses a pick against an EXPIRED reservation and keeps the article stored', async () => {
    seedReservation(state, { expiresAt: PAST, status: 'EXPIRED', allocationStatus: 'RELEASED' });

    await expect(
      service.orderSortingAssign(
        { articleCode: 'ART-00000001', containerCode: 'BIN-000001', reservationId: 'res-1' },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(state.article.status).toBe('STORED');
    expect(state.article.orderId).toBeNull();
    expect(state.allocations[0].status).toBe('RELEASED');
  });

  it('refuses a pick when a live hold is past its expiry timestamp', async () => {
    seedReservation(state, { expiresAt: PAST });

    await expect(
      service.orderSortingAssign(
        { articleCode: 'ART-00000001', containerCode: 'BIN-000001', reservationId: 'res-1' },
        actor,
      ),
    ).rejects.toMatchObject({
      response: { message: 'Reservation expired; release or recreate it before picking.' },
    });
    expect(state.article.status).toBe('STORED');
    expect(state.allocations[0].status).toBe('HELD');
  });

  it('keeps the released article reusable by a new reservation', async () => {
    seedReservation(state, { allocationStatus: 'RELEASED', status: 'RELEASED' });

    await service.orderSortingAssign(
      { articleCode: 'ART-00000001', containerCode: 'BIN-000001' },
      actor,
    );

    // Nothing was held, so the pick proceeds with no reservation bookkeeping.
    expect(state.article.status).toBe('IN_CUSTOMER_BIN');
    expect(state.allocations[0].status).toBe('RELEASED');
    expect(state.audits.some((a) => a.action === 'INVENTORY_RESERVATION_CONSUMED')).toBe(false);
  });

  it('refuses an unreserved pick when a foreign hold exists at the pre-flight read', async () => {
    // A worker with no reservationId tries to pick a unit held for a different
    // fulfillment group. The pre-flight guard must refuse — the pick can never
    // silently steal a hold that belongs to another group.
    seedReservation(state, { masterOrderReference: 'ORDER-OTHER' });

    await expect(
      service.orderSortingAssign(
        { articleCode: 'ART-00000001', containerCode: 'BIN-000001' },
        actor,
      ),
    ).rejects.toMatchObject({
      response: { message: 'Article is reserved for another fulfillment group; use its matching reservation.' },
    });
    expect(state.article.status).toBe('STORED');
  });

  it('refuses when an own-group hold vanishes inside the transaction and a reservationId was supplied', async () => {
    // The worker claims reservation res-1. Between the pre-flight read and the
    // transaction, a sweep releases the hold. Proceeding would pick the unit
    // against a reservation that no longer holds it — the transaction guard
    // must refuse and the caller retries.
    seedReservation(state);
    const realFindMany = prisma.inventoryReservationAllocation.findMany.getMockImplementation();
    prisma.inventoryReservationAllocation.findMany.mockImplementation(async (args: any) => {
      const rows = await realFindMany(args);
      state.allocations.forEach((a: any) => { if (a.status === 'HELD') a.status = 'RELEASED'; });
      return rows;
    });

    await expect(
      service.orderSortingAssign(
        { articleCode: 'ART-00000001', containerCode: 'BIN-000001', reservationId: 'res-1' },
        actor,
      ),
    ).rejects.toMatchObject({ response: { message: 'Reservation no longer holds this article.' } });
    expect(state.article.status).toBe('STORED');
    expect(state.article.orderId).toBeNull();
  });

  it('rolls the pick back atomically when the hold is released between the pre-flight read and the transaction', async () => {
    seedReservation(state);
    // Pre-flight read sees the hold; by the time the transaction runs, a
    // concurrent release has already freed the allocation. The conditional
    // `updateMany({ where: { id, status: 'HELD' } })` is the authoritative
    // guard — the pre-flight read is advisory only.
    const realUpdateMany = prisma.__tx.inventoryReservationAllocation.updateMany.getMockImplementation();
    prisma.__tx.inventoryReservationAllocation.updateMany.mockImplementation(async (args: any) => {
      state.allocations[0].status = 'RELEASED'; // the racing release lands first
      return realUpdateMany(args);
    });

    await expect(
      service.orderSortingAssign(
        { articleCode: 'ART-00000001', containerCode: 'BIN-000001', reservationId: 'res-1' },
        actor,
      ),
    ).rejects.toMatchObject({
      response: { message: 'Reservation allocation changed; retry the scan.' },
    });
    expect(state.article.status).toBe('STORED');
    expect(state.article.orderId).toBeNull();
    expect(state.reservations[0].status).toBe('RESERVED');
  });

  // ------------------------------------------------------------------
  // happy path without any reservation stays untouched
  // ------------------------------------------------------------------

  it('picks an unreserved article without any reservation side effects', async () => {
    const result = await service.orderSortingAssign(
      { articleCode: 'ART-00000001', containerCode: 'BIN-000001' },
      actor,
    );

    expect(state.article.status).toBe('IN_CUSTOMER_BIN');
    expect(result.flash).toMatchObject({ bin: 'BIN-000001', customer: 'CUSTOMER-1' });
    expect(state.audits.some((a) => a.action === 'INVENTORY_RESERVATION_CONSUMED')).toBe(false);
    expect(state.audits.some((a) => a.action === 'ITEM_PICKED')).toBe(true);
  });
});
