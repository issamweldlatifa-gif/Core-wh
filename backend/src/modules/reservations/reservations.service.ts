import { ConflictException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CreateReservationDto } from './reservations.dto';

@Injectable()
export class ReservationsService implements OnModuleInit, OnModuleDestroy {
  private expiryTimer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  onModuleInit() {
    this.expiryTimer = setInterval(() => { void this.expireDue().catch(() => undefined); }, 60_000);
    this.expiryTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.expiryTimer) clearInterval(this.expiryTimer);
  }

  private normalize(dto: CreateReservationDto) {
    const lines = dto.lines.map((line) => ({ sku: line.sku.trim(), quantity: Number(line.quantity) }))
      .sort((a, b) => a.sku.localeCompare(b.sku));
    if (lines.some((line) => !line.sku || !Number.isSafeInteger(line.quantity) || line.quantity < 1)) {
      throw new ConflictException({ code: 'INVALID_RESERVATION_LINES' });
    }
    const consolidated = new Map<string, number>();
    for (const line of lines) consolidated.set(line.sku, (consolidated.get(line.sku) || 0) + line.quantity);
    const request = {
      masterOrderReference: dto.masterOrderReference.trim(),
      fulfillmentGroupRef: dto.fulfillmentGroupRef.trim(),
      warehouseCode: dto.warehouseCode.trim().toUpperCase(),
      expiresAt: dto.expiresAt ? new Date(dto.expiresAt).toISOString() : null,
      lines: [...consolidated].map(([sku, quantity]) => ({ sku, quantity })),
    };
    if (!request.masterOrderReference || !request.fulfillmentGroupRef || !request.warehouseCode
      || request.lines.some((line) => !Number.isSafeInteger(line.quantity))) {
      throw new ConflictException({ code: 'INVALID_RESERVATION_REQUEST' });
    }
    return { request, hash: createHash('sha256').update(JSON.stringify(request)).digest('hex') };
  }

  /** Lazy durable expiry sweep; each reservation is claimed once transactionally. */
  async expireDue(stamp = new Date()) {
    const due = await this.prisma.inventoryReservation.findMany({
      where: { status: { in: ['RESERVED', 'PARTIALLY_FULFILLED'] }, expiresAt: { lte: stamp } },
      select: { id: true, masterOrderReference: true }, take: 100,
    });
    let expired = 0;
    for (const row of due) {
      const changed = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.inventoryReservation.updateMany({
          where: { id: row.id, status: { in: ['RESERVED', 'PARTIALLY_FULFILLED'] }, expiresAt: { lte: stamp } },
          data: { status: 'EXPIRED', releasedAt: stamp },
        });
        if (claimed.count !== 1) return false;
        await tx.inventoryReservationAllocation.updateMany({
          where: { line: { reservationId: row.id }, status: 'HELD' },
          data: { status: 'RELEASED', releasedAt: stamp },
        });
        await this.audit.log({ actorUserId: null, action: 'INVENTORY_RESERVATION_RELEASED',
          entityType: 'inventory_reservation', entityId: row.id,
          metadata: { reason: 'automatic expiry', masterOrderReference: row.masterOrderReference } }, tx);
        return true;
      });
      if (changed) expired++;
    }
    return { expired };
  }

  async create(dto: CreateReservationDto, actorId?: string) {
    await this.expireDue();
    const { request, hash } = this.normalize(dto);
    const key = dto.idempotencyKey.trim();
    if (!key) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    const existing = await this.prisma.inventoryReservation.findUnique({ where: { idempotencyKey: key } });
    if (existing) {
      if (existing.requestHash !== hash) throw new ConflictException({ code: 'RESERVATION_CONTENT_CONFLICT' });
      return { outcome: 'REPLAY', reservation: await this.detail(existing.id) };
    }

    try {
      const reservation = await this.prisma.$transaction(async (tx) => {
        const replay = await tx.inventoryReservation.findUnique({ where: { idempotencyKey: key } });
        if (replay) {
          if (replay.requestHash !== hash) throw new ConflictException({ code: 'RESERVATION_CONTENT_CONFLICT' });
          return replay;
        }
        const warehouse = await tx.warehouse.findUnique({ where: { code: request.warehouseCode } });
        if (!warehouse || warehouse.status !== 'ACTIVE') throw new NotFoundException({ code: 'RESERVATION_WAREHOUSE_NOT_FOUND' });
        if (request.expiresAt && Date.parse(request.expiresAt) <= Date.now()) {
          throw new ConflictException({ code: 'RESERVATION_EXPIRY_MUST_BE_FUTURE' });
        }

        const id = randomUUID();
        const created = await tx.inventoryReservation.create({ data: {
          id, idempotencyKey: key, requestHash: hash,
          masterOrderReference: request.masterOrderReference,
          fulfillmentGroupRef: request.fulfillmentGroupRef,
          warehouseId: warehouse.id,
          expiresAt: request.expiresAt ? new Date(request.expiresAt) : null,
          createdBy: actorId ?? null,
          lines: { create: request.lines.map((line) => ({ id: randomUUID(), sku: line.sku, requested: line.quantity })) },
        }, include: { lines: true } });

        for (const line of created.lines) {
          const articles = await tx.articleUnit.findMany({
            where: {
              sku: line.sku, status: 'STORED', currentLocationId: { not: null }, orderId: null,
              reservationAllocations: { none: { status: { in: ['HELD', 'CONSUMED'] } } },
              currentLocation: { zone: { warehouseId: warehouse.id } },
            },
            orderBy: [{ storedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
            take: line.requested,
            select: { id: true },
          });
          if (articles.length !== line.requested) {
            throw new ConflictException({ code: 'INSUFFICIENT_AVAILABLE_STOCK', sku: line.sku, requested: line.requested, available: articles.length });
          }
          await tx.inventoryReservationAllocation.createMany({ data: articles.map((article) => ({
            id: randomUUID(), lineId: line.id, articleUnitId: article.id,
          })) });
        }
        await this.audit.log({
          actorUserId: actorId ?? null, action: 'INVENTORY_RESERVED',
          entityType: 'inventory_reservation', entityId: created.id,
          metadata: { masterOrderReference: request.masterOrderReference, fulfillmentGroupRef: request.fulfillmentGroupRef,
            warehouseCode: request.warehouseCode, lineCount: created.lines.length,
            reservedUnitCount: request.lines.reduce((sum, line) => sum + line.quantity, 0) },
        }, tx);
        return created;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      return { outcome: 'CREATED', reservation: await this.detail(reservation.id) };
    } catch (error: any) {
      if (error?.code === 'P2002' || error?.code === 'P2034') {
        const winner = await this.prisma.inventoryReservation.findUnique({ where: { idempotencyKey: key } });
        if (winner) {
          if (winner.requestHash !== hash) throw new ConflictException({ code: 'RESERVATION_CONTENT_CONFLICT' });
          return { outcome: 'REPLAY', reservation: await this.detail(winner.id) };
        }
        if (error.code === 'P2034') throw new ConflictException({ code: 'RESERVATION_CONCURRENT_RETRY_REQUIRED' });
      }
      throw error;
    }
  }

  async release(id: string, reason?: string, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.inventoryReservation.findUnique({ where: { id } });
      if (!current) throw new NotFoundException({ code: 'RESERVATION_NOT_FOUND' });
      if (current.status === 'RELEASED' || current.status === 'EXPIRED') return current;
      if (current.status === 'FULFILLED') throw new ConflictException({ code: 'FULFILLED_RESERVATION_CANNOT_RELEASE' });
      const stamp = new Date();
      const claimed = await tx.inventoryReservation.updateMany({
        where: { id, status: { in: ['RESERVED', 'PARTIALLY_FULFILLED'] } },
        data: { status: 'RELEASED', releasedAt: stamp },
      });
      if (claimed.count !== 1) throw new ConflictException({ code: 'RESERVATION_STATE_CHANGED' });
      // A unit already PICKED into a customer bin is CONSUMED, not HELD: a
      // release must never free it back into availability. Only the still-held
      // allocations are released here; consumed ones keep their allocation.
      await tx.inventoryReservationAllocation.updateMany({
        where: { line: { reservationId: id }, status: 'HELD' },
        data: { status: 'RELEASED', releasedAt: stamp },
      });
      const updated = await tx.inventoryReservation.findUnique({ where: { id } });
      const consumedCount = await tx.inventoryReservationAllocation.count({
        where: { line: { reservationId: id }, status: 'CONSUMED' },
      });
      await this.audit.log({
        actorUserId: actorId ?? null, action: 'INVENTORY_RESERVATION_RELEASED',
        entityType: 'inventory_reservation', entityId: id,
        metadata: { reason: reason?.trim().slice(0, 500) || null, masterOrderReference: current.masterOrderReference,
          // A partial release leaves already-picked units in the customer bin;
          // surface the count so the audit trail explains why they stay.
          ...(consumedCount > 0 ? { consumedUnitsRetained: consumedCount } : {}) },
      }, tx);
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async detail(id: string) {
    const row = await this.prisma.inventoryReservation.findUnique({
      where: { id }, include: { warehouse: { select: { id: true, code: true, name: true } },
        lines: { include: { allocations: { select: { id: true, articleUnitId: true, status: true, releasedAt: true } } } } },
    });
    if (!row) throw new NotFoundException({ code: 'RESERVATION_NOT_FOUND' });
    return row;
  }
}
