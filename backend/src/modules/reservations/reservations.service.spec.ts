import { ConflictException } from '@nestjs/common';
import { ReservationsService } from './reservations.service';

const request = {
  idempotencyKey: 'reserve:order-1:stock-1',
  masterOrderReference: 'ORDER-1', fulfillmentGroupRef: 'FG-STOCK-1', warehouseCode: 'fr-main',
  lines: [{ sku: 'SKU-A', quantity: 2 }],
};

describe('ReservationsService', () => {
  let service: ReservationsService;
  let state: any;
  let prisma: any;

  beforeEach(() => {
    state = { reservations: new Map(), allocations: [], articles: [ { id: 'a1' }, { id: 'a2' } ] };
    const findReservation = async ({ where }: any) => where.id
      ? state.reservations.get(where.id) ?? null
      : [...state.reservations.values()].find((r: any) => r.idempotencyKey === where.idempotencyKey) ?? null;
    const tx: any = {
      inventoryReservation: {
        findUnique: jest.fn(findReservation),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: data.id, status: 'RESERVED', ...data, lines: data.lines.create.map((line: any) => ({ ...line, allocations: [] })) };
          state.reservations.set(row.id, row); return row;
        }),
        update: jest.fn(async ({ where, data }: any) => { const row = state.reservations.get(where.id); Object.assign(row, data); return row; }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const row = state.reservations.get(where.id);
          if (!row || !(where.status?.in ?? []).includes(row.status) || (where.expiresAt?.lte && new Date(row.expiresAt) > where.expiresAt.lte)) return { count: 0 };
          Object.assign(row, data); return { count: 1 };
        }),
      },

      warehouse: { findUnique: jest.fn(async () => ({ id: 'warehouse-1', code: 'FR-MAIN', status: 'ACTIVE' })) },
      articleUnit: { findMany: jest.fn(async ({ take }: any) => state.articles.slice(0, take)) },
      inventoryReservationAllocation: {
        createMany: jest.fn(async ({ data }: any) => { state.allocations.push(...data.map((a: any) => ({ ...a, status: 'HELD' }))); return { count: data.length }; }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const rows = state.allocations.filter((a: any) => a.status === where.status);
          rows.forEach((a: any) => Object.assign(a, data)); return { count: rows.length };
        }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    prisma = {
      inventoryReservation: {
        findUnique: jest.fn(async ({ where }: any) => findReservation({ where })),
        findMany: jest.fn(async ({ where }: any) => [...state.reservations.values()].filter((r: any) =>
          where.status.in.includes(r.status) && r.expiresAt && new Date(r.expiresAt) <= where.expiresAt.lte)),
      },
      $transaction: jest.fn(async (fn: any) => {
        const before = { reservations: new Map(state.reservations), allocations: [...state.allocations] };
        try { return await fn(tx); } catch (error) {
          state.reservations = before.reservations; state.allocations = before.allocations; throw error;
        }
      }),
      __tx: tx,
    };
    service = new ReservationsService(prisma, { log: jest.fn(async (input: any, txClient?: any) => txClient.auditLog.create({ data: input })) } as any);
    // Detail uses the public Prisma client; provide a safe, allocation-only read model.
    prisma.inventoryReservation.findUnique.mockImplementation(async ({ where }: any) => {
      const row = where.id ? state.reservations.get(where.id) ?? null
        : [...state.reservations.values()].find((r: any) => r.idempotencyKey === where.idempotencyKey) ?? null;
      if (!row) return null;
      return { ...row, warehouse: { id: 'warehouse-1', code: 'FR-MAIN', name: 'France Main' },
        lines: row.lines.map((line: any) => ({ ...line, allocations: state.allocations.filter((a: any) => a.lineId === line.id) })) };
    });
  });

  it('atomically reserves stored article units and replays the identical request', async () => {
    const first = await service.create(request, 'operator-1');
    const replay = await service.create({ ...request, warehouseCode: 'FR-MAIN' }, 'operator-2');
    expect(first.outcome).toBe('CREATED');
    expect(first.reservation.lines[0].allocations).toHaveLength(2);
    expect(replay.outcome).toBe('REPLAY');
    expect(replay.reservation.id).toBe(first.reservation.id);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('rejects changed content under the same idempotency key', async () => {
    await service.create(request);
    await expect(service.create({ ...request, lines: [{ sku: 'SKU-A', quantity: 1 }] })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('rolls back a reservation when physical stock is insufficient', async () => {
    state.articles = [{ id: 'a1' }];
    await expect(service.create(request)).rejects.toMatchObject({ response: { code: 'INSUFFICIENT_AVAILABLE_STOCK' } });
    expect(state.reservations.size).toBe(0);
    expect(state.allocations).toHaveLength(0);
  });

  it('expires due reservations and releases only held allocations', async () => {
    const created = await service.create({ ...request, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    const stored = state.reservations.get(created.reservation.id);
    stored.expiresAt = new Date(Date.now() - 1_000);
    const result = await service.expireDue();
    expect(result.expired).toBe(1);
    expect(stored.status).toBe('EXPIRED');
    expect(state.allocations.every((a: any) => a.status === 'RELEASED')).toBe(true);
  });

  it('releases held allocations idempotently without deleting their audit rows', async () => {
    const created = await service.create(request);
    const first = await service.release(created.reservation.id, 'order cancelled');
    const second = await service.release(created.reservation.id);
    expect(first?.status).toBe('RELEASED');
    expect(second?.status).toBe('RELEASED');
    expect(state.allocations).toHaveLength(2);
    expect(state.allocations.every((a: any) => a.status === 'RELEASED')).toBe(true);
  });
});
