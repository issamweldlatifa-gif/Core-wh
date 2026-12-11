import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../modules/audit/audit.service';
import { PurchaseCardEventDto } from './dto/purchase-card.dto';

@Injectable()
export class PurchaseCardReceiverService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(filters: { search?: string; take?: number; skip?: number } = {}) {
    const search = (filters.search ?? '').trim();
    const where = search ? { OR: [
      { purchaseCardId: { contains: search, mode: 'insensitive' as const } },
      { masterOrderReference: { contains: search, mode: 'insensitive' as const } },
      { customerReference: { contains: search, mode: 'insensitive' as const } },
    ] } : {};
    const take = Math.min(Math.max(1, Math.trunc(filters.take ?? 50)), 200);
    const skip = Math.max(0, Math.trunc(filters.skip ?? 0));
    const [data, total] = await Promise.all([
      this.prisma.inboundPurchaseCard.findMany({ where, orderBy: { receivedAt: 'desc' }, take, skip,
        include: { destinationWarehouse: { select: { code: true, name: true } }, _count: { select: { lines: true, parcels: true } } } }),
      this.prisma.inboundPurchaseCard.count({ where }),
    ]);
    return { data: data.map((card: any) => ({
      id: card.id, purchaseCardId: card.purchaseCardId, masterOrderReference: card.masterOrderReference,
      customerReference: card.customerReference, destinationWarehouse: card.destinationWarehouse,
      sourceLane: card.sourceLane, supplierName: card.supplierName, status: card.status,
      lines: card._count.lines, parcels: card._count.parcels, receivedAt: card.receivedAt,
    })), total, take, skip };
  }

  async detail(purchaseCardId: string) {
    const card = await this.prisma.inboundPurchaseCard.findUnique({
      where: { purchaseCardId }, include: { destinationWarehouse: { select: { code: true, name: true } },
        lines: { orderBy: { lineReference: 'asc' } }, parcels: { orderBy: { parcelCode: 'asc' } } },
    });
    if (!card) throw new NotFoundException('Inbound Purchase Card not found.');
    return {
      id: card.id, purchaseCardId: card.purchaseCardId, masterOrderReference: card.masterOrderReference,
      customerReference: card.customerReference, destinationWarehouse: card.destinationWarehouse,
      sourceLane: card.sourceLane, supplierName: card.supplierName, supplierUrl: card.supplierUrl,
      status: card.status, receivedAt: card.receivedAt,
      lines: card.lines.map((line: any) => ({ lineReference: line.lineReference, productName: line.productName,
        sku: line.sku, productReference: line.productReference, variant: line.variant, color: line.color,
        size: line.size, orderedQuantity: line.orderedQuantity })),
      parcels: card.parcels.map((parcel: any) => ({ parcelCode: parcel.parcelCode, carrier: parcel.carrier,
        trackingNumber: parcel.trackingNumber, trackingUrl: parcel.trackingUrl, status: parcel.status,
        warehouseCode: parcel.warehouseCode, shippedAt: parcel.shippedAt })),
    };
  }

  private canonical(dto: PurchaseCardEventDto) {
    return {
      contractVersion: dto.contractVersion,
      eventId: dto.eventId.trim(),
      correlationId: dto.correlationId.trim(),
      sourceSystem: dto.sourceSystem,
      occurredAt: new Date(dto.occurredAt).toISOString(),
      purchaseCardId: dto.purchaseCardId.trim(),
      masterOrderReference: dto.masterOrderReference.trim(),
      customerReference: dto.customerReference.trim(),
      destinationWarehouseCode: dto.destinationWarehouseCode.trim().toUpperCase(),
      sourceLane: dto.sourceLane,
      supplierName: dto.supplierName?.trim() || null,
      supplierUrl: dto.supplierUrl?.trim() || null,
      lines: dto.lines.map((line) => ({
        lineReference: line.lineReference.trim(), productName: line.productName.trim(),
        sku: line.sku?.trim() || null, productReference: line.productReference?.trim() || null,
        variant: line.variant?.trim() || null, color: line.color?.trim() || null, size: line.size?.trim() || null,
        orderedQuantity: line.orderedQuantity,
      })).sort((a, b) => a.lineReference.localeCompare(b.lineReference)),
      parcels: (dto.parcels ?? []).map((parcel) => ({
        parcelCode: parcel.parcelCode.trim(), carrier: parcel.carrier?.trim() || null,
        trackingNumber: parcel.trackingNumber?.trim() || null, trackingUrl: parcel.trackingUrl?.trim() || null,
        status: parcel.status?.trim() || null, warehouseCode: parcel.warehouseCode?.trim().toUpperCase() || null,
        shippedAt: parcel.shippedAt ? new Date(parcel.shippedAt).toISOString() : null,
      })).sort((a, b) => a.parcelCode.localeCompare(b.parcelCode)),
    };
  }

  async receive(dto: PurchaseCardEventDto, actor: { apiClientId?: string | null; idempotencyKey?: string | null }, ip?: string | null) {
    const payload = this.canonical(dto);
    const contentHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const existing = await this.prisma.inboundPurchaseCard.findUnique({
      where: { purchaseCardId: payload.purchaseCardId }, include: { lines: true },
    });
    if (existing) {
      if (existing.contentHash !== contentHash) {
        throw new ConflictException({ code: 'PURCHASE_CARD_CONTENT_CONFLICT', message: 'This Purchase Card ID was already received with different content.' });
      }
      const arrival = await this.prisma.expectedArrival.findUnique({ where: { customerArrivalCardId: `PURCHASE_CARD:${payload.purchaseCardId}` }, select: { id: true, code: true } });
      if (!arrival) {
        throw new ConflictException({ code: 'PURCHASE_CARD_PROJECTION_INCOMPLETE', message: 'Purchase Card exists without its expected-arrival projection; operator recovery is required.' });
      }
      return { businessAck: 'ACCEPTED', outcome: 'REPLAY', purchaseCardId: existing.purchaseCardId, warehouseProjectionId: existing.id,
        expectedArrivalId: arrival.id, expectedArrivalCode: arrival.code };
    }

    const warehouse = await this.prisma.warehouse.findUnique({ where: { code: payload.destinationWarehouseCode } });
    if (!warehouse || warehouse.status !== 'ACTIVE') {
      throw new NotFoundException({ code: 'DESTINATION_WAREHOUSE_NOT_FOUND', message: 'Destination warehouse is missing or inactive.' });
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.inboundPurchaseCard.create({
          data: {
            purchaseCardId: payload.purchaseCardId,
            contractVersion: payload.contractVersion,
            eventId: payload.eventId,
            correlationId: payload.correlationId,
            sourceSystem: payload.sourceSystem,
            occurredAt: new Date(payload.occurredAt),
            masterOrderReference: payload.masterOrderReference,
            customerReference: payload.customerReference,
            destinationWarehouseId: warehouse.id,
            sourceLane: payload.sourceLane,
            supplierName: payload.supplierName,
            supplierUrl: payload.supplierUrl,
            contentHash,
            idempotencyKey: actor.idempotencyKey || null,
            lines: { create: payload.lines },
            parcels: { create: payload.parcels.map((parcel) => ({ ...parcel, shippedAt: parcel.shippedAt ? new Date(parcel.shippedAt) : null })) },
          },
          include: { lines: true },
        });
        const expectedArrival = await tx.expectedArrival.create({
          data: {
            code: `WAR-${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
            customerArrivalCardId: `PURCHASE_CARD:${payload.purchaseCardId}`,
            arrivalId: payload.purchaseCardId,
            arrivalReference: payload.masterOrderReference,
            // Opaque CRM-owned reference only; never copy names, contact details, or supplier into customer/store identity fields.
            customerId: payload.customerReference,
            customerName: 'ZAYROVI CRM',
            status: 'EXPECTED',
            source: 'ZAYROVI_PURCHASE_CARD',
            productCount: payload.lines.length,
            totalUnits: payload.lines.reduce((sum, line) => sum + line.orderedQuantity, 0),
            apiClientId: actor.apiClientId ?? null,
            idempotencyKey: actor.idempotencyKey || null,
            receivedViaApi: true,
            receivedViaApiAt: new Date(),
            items: { create: payload.lines.map((line) => ({
              productId: line.sku,
              sku: line.sku,
              reference: line.productReference || line.lineReference,
              productName: line.productName,
              quantity: line.orderedQuantity,
              variant: line.variant,
              color: line.color,
              size: line.size,
              originalPayload: { purchaseCardId: payload.purchaseCardId, lineReference: line.lineReference } as any,
            })) },
          },
          select: { id: true, code: true },
        });
        for (const parcel of payload.parcels) {
          await tx.warehouseShipment.create({
            data: {
              code: `WSHP-${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
              externalShipmentId: `PURCHASE_CARD:${payload.purchaseCardId}:${parcel.parcelCode}`,
              shipmentReference: parcel.parcelCode,
              idempotencyKey: actor.idempotencyKey ? `${actor.idempotencyKey}:${parcel.parcelCode}` : null,
              arrivalId: expectedArrival.id,
              externalArrivalId: payload.purchaseCardId,
              arrivalReference: payload.masterOrderReference,
              sourceType: 'OTHER',
              sourceReference: payload.purchaseCardId,
              carrierName: parcel.carrier,
              trackingNumber: parcel.trackingNumber,
              trackingUrl: parcel.trackingUrl,
              trackingStatus: 'UNKNOWN',
              suiviCode: parcel.trackingNumber,
              originalPayload: parcel as any,
              sourceProject: 'ZAYROVI',
              shippedAt: parcel.shippedAt ? new Date(parcel.shippedAt) : null,
              totalCartons: 1,
              cartons: { create: {
                externalCartonId: `PURCHASE_CARD:${payload.purchaseCardId}:${parcel.parcelCode}`,
                cartonReference: parcel.parcelCode,
                suiviCode: parcel.trackingNumber,
                trackingCode: parcel.trackingNumber,
                entityType: 'CARTON',
                originalPayload: parcel as any,
                sourceProject: 'ZAYROVI',
                cartonNumber: 1,
                totalCartons: 1,
                status: 'EXPECTED',
              } },
            },
          });
        }
        await this.audit.log({
          actorUserId: null,
          action: 'PURCHASE_CARD_RECEIVED',
          entityType: 'inbound_purchase_card',
          entityId: created.id,
          ipAddress: ip ?? null,
          metadata: { purchaseCardId: created.purchaseCardId, masterOrderReference: created.masterOrderReference,
            destinationWarehouseCode: payload.destinationWarehouseCode, sourceLane: created.sourceLane,
            lineCount: created.lines.length, apiClientId: actor.apiClientId ?? null },
        }, tx);
        return { businessAck: 'ACCEPTED', outcome: 'CREATED', purchaseCardId: created.purchaseCardId,
          warehouseProjectionId: created.id, expectedArrivalId: expectedArrival.id, expectedArrivalCode: expectedArrival.code };
      });
    } catch (error: any) {
      // A concurrent retry can win after the initial read; resolve it as an ACK if identical.
      if (error?.code === 'P2002') {
        const winner = await this.prisma.inboundPurchaseCard.findUnique({ where: { purchaseCardId: payload.purchaseCardId } });
        if (winner?.contentHash === contentHash) {
          const arrival = await this.prisma.expectedArrival.findUnique({ where: { customerArrivalCardId: `PURCHASE_CARD:${payload.purchaseCardId}` }, select: { id: true, code: true } });
          if (!arrival) throw new ConflictException({ code: 'PURCHASE_CARD_PROJECTION_INCOMPLETE', message: 'Concurrent Purchase Card projection is incomplete; operator recovery is required.' });
          return { businessAck: 'ACCEPTED', outcome: 'REPLAY', purchaseCardId: winner.purchaseCardId,
            warehouseProjectionId: winner.id, expectedArrivalId: arrival.id, expectedArrivalCode: arrival.code };
        }
      }
      throw error;
    }
  }
}
