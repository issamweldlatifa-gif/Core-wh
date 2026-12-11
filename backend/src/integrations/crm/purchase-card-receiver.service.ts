import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../modules/audit/audit.service';
import { PurchaseCardEventDto } from './dto/purchase-card.dto';

@Injectable()
export class PurchaseCardReceiverService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private canonical(dto: PurchaseCardEventDto) {
    return {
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
      return { businessAck: 'ACCEPTED', outcome: 'REPLAY', purchaseCardId: existing.purchaseCardId, warehouseProjectionId: existing.id };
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
        return { businessAck: 'ACCEPTED', outcome: 'CREATED', purchaseCardId: created.purchaseCardId, warehouseProjectionId: created.id };
      });
    } catch (error: any) {
      // A concurrent retry can win after the initial read; resolve it as an ACK if identical.
      if (error?.code === 'P2002') {
        const winner = await this.prisma.inboundPurchaseCard.findUnique({ where: { purchaseCardId: payload.purchaseCardId } });
        if (winner?.contentHash === contentHash) return { businessAck: 'ACCEPTED', outcome: 'REPLAY', purchaseCardId: winner.purchaseCardId, warehouseProjectionId: winner.id };
      }
      throw error;
    }
  }
}
