import { ConflictException, NotFoundException } from '@nestjs/common';
import { PurchaseCardReceiverService } from './purchase-card-receiver.service';
import { PurchaseCardEventDto } from './dto/purchase-card.dto';

const payload: PurchaseCardEventDto = {
  contractVersion: '1.0', eventId: 'purchase-card:PC-001:v1', correlationId: 'order:ORD-001', sourceSystem: 'ZAYROVI_CRM', occurredAt: '2026-12-11T10:00:00.000Z',
  purchaseCardId: 'PC-001', masterOrderReference: 'ORD-001', customerReference: 'CUST-OPAQUE-9',
  destinationWarehouseCode: 'FR-MAIN', sourceLane: 'Z_SOURCING', supplierName: 'Supplier', supplierUrl: 'https://supplier.example/item/1',
  lines: [{ lineReference: 'LINE-1', productName: 'Cotton shirt', sku: 'SHIRT-M', productReference: 'offer-1', variant: 'M', color: 'Blue', size: 'M', orderedQuantity: 2 }],
  parcels: [{ parcelCode: 'PARCEL-001', carrier: 'DHL Express', trackingNumber: 'TRACK-001', status: 'IN_TRANSIT', warehouseCode: 'FR-MAIN', shippedAt: '2026-12-11T10:00:00.000Z' }],
};

describe('PurchaseCardReceiverService', () => {
  const warehouse = { id: 'warehouse-fr', code: 'FR-MAIN', status: 'ACTIVE' };
  let prisma: any;
  let audit: any;
  let service: PurchaseCardReceiverService;

  beforeEach(() => {
    const created: any[] = [];
    const expectedArrivals: any[] = [];
    const warehouseShipments: any[] = [];
    prisma = {
      createdRows: [],
      warehouse: { findUnique: jest.fn().mockResolvedValue(warehouse) },
      inboundPurchaseCard: {
        findUnique: jest.fn(async ({ where }: any) => created.find((row) => row.purchaseCardId === where.purchaseCardId) ?? null),
      },
      expectedArrival: { findUnique: jest.fn(async () => expectedArrivals[0] ?? null) },
      expectedArrivals,
      warehouseShipments,
      $transaction: jest.fn(async (work: any) => work({
        inboundPurchaseCard: { create: jest.fn(async ({ data }: any) => {
          const row = { id: `projection-${created.length + 1}`, ...data, lines: data.lines.create, parcels: data.parcels.create };
          created.push(row);
          prisma.createdRows.push(row);
          return row;
        }) },
        expectedArrival: { create: jest.fn(async ({ data }: any) => {
          const row = { id: 'arrival-1', code: 'WAR-TEST001', ...data };
          expectedArrivals.push(row);
          return { id: row.id, code: row.code };
        }) },
        warehouseShipment: { create: jest.fn(async ({ data }: any) => {
          warehouseShipments.push(data);
          return data;
        }) },
      })),
    };
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    service = new PurchaseCardReceiverService(prisma, audit);
  });

  it('accepts a Purchase Card as an idempotent WHS projection, not a physical receipt', async () => {
    const first = await service.receive(payload, { apiClientId: 'crm-client', idempotencyKey: 'pc-event-001' }, '127.0.0.1');
    const replay = await service.receive({ ...payload, lines: [...payload.lines] }, { apiClientId: 'crm-client', idempotencyKey: 'pc-event-001' });
    expect(first).toMatchObject({ businessAck: 'ACCEPTED', outcome: 'CREATED', purchaseCardId: 'PC-001' });
    expect(replay).toMatchObject({ businessAck: 'ACCEPTED', outcome: 'REPLAY', purchaseCardId: 'PC-001', expectedArrivalId: 'arrival-1' });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0]).toMatchObject({ action: 'PURCHASE_CARD_RECEIVED', entityType: 'inbound_purchase_card' });
    expect(prisma.createdRows[0].parcels).toEqual([expect.objectContaining({ trackingNumber: 'TRACK-001', warehouseCode: 'FR-MAIN' })]);
    expect(prisma.createdRows[0]).toMatchObject({ contractVersion: '1.0', eventId: 'purchase-card:PC-001:v1', correlationId: 'order:ORD-001', sourceSystem: 'ZAYROVI_CRM' });
    expect(first).toMatchObject({ expectedArrivalId: 'arrival-1', expectedArrivalCode: expect.stringMatching(/^WAR-[A-F0-9]{8}$/) });
    expect(prisma.expectedArrivals[0]).toMatchObject({ source: 'ZAYROVI_PURCHASE_CARD', customerId: 'CUST-OPAQUE-9', customerName: 'ZAYROVI CRM', totalUnits: 2 });
    expect(prisma.expectedArrivals[0].items.create[0]).toMatchObject({ productId: 'SHIRT-M', reference: 'offer-1' });
    expect(prisma.expectedArrivals[0].items.create[0].originalPayload).toMatchObject({ purchaseCardId: 'PC-001', lineReference: 'LINE-1' });
    expect(prisma.expectedArrivals).toHaveLength(1);
    expect(prisma.warehouseShipments).toHaveLength(1);
    expect(prisma.warehouseShipments[0]).toMatchObject({ trackingNumber: 'TRACK-001', sourceProject: 'ZAYROVI', totalCartons: 1 });
    expect(prisma.warehouseShipments[0].cartons.create).toMatchObject({ externalCartonId: 'PURCHASE_CARD:PC-001:PARCEL-001', status: 'EXPECTED' });
  });

  it('rejects a changed payload for an already received Purchase Card ID', async () => {
    await service.receive(payload, {});
    await expect(service.receive({ ...payload, lines: [{ ...payload.lines[0], orderedQuantity: 3 }] }, {}))
      .rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('provides an admin projection read model with lines and supplier parcel tracking only', async () => {
    prisma.inboundPurchaseCard.findUnique.mockResolvedValue({
      id: 'projection-1', purchaseCardId: 'PC-001', masterOrderReference: 'ORD-001', customerReference: 'CUST-OPAQUE-9',
      destinationWarehouse: { code: 'FR-MAIN', name: 'France Main' }, sourceLane: 'Z_SOURCING',
      supplierName: 'Supplier', supplierUrl: null, status: 'ACCEPTED', receivedAt: new Date('2026-12-11T10:00:00.000Z'),
      contentHash: 'internal-hash', idempotencyKey: 'secret-key',
      lines: [{ lineReference: 'LINE-1', productName: 'Cotton shirt', sku: 'SHIRT-M', productReference: null,
        variant: 'M', color: 'Blue', size: 'M', orderedQuantity: 2 }],
      parcels: [{ parcelCode: 'PARCEL-001', carrier: 'DHL Express', trackingNumber: 'TRACK-001', trackingUrl: null,
        status: 'IN_TRANSIT', warehouseCode: 'FR-MAIN', shippedAt: new Date('2026-12-11T10:00:00.000Z') }],
    });
    const result = await service.detail('PC-001');
    expect(result.lines[0]).toMatchObject({ sku: 'SHIRT-M', orderedQuantity: 2 });
    expect(result.parcels[0]).toMatchObject({ trackingNumber: 'TRACK-001', carrier: 'DHL Express' });
    expect(result).not.toHaveProperty('contentHash');
    expect(result).not.toHaveProperty('idempotencyKey');
  });

  it('refuses an inactive or unknown destination warehouse', async () => {
    prisma.warehouse.findUnique.mockResolvedValue({ ...warehouse, status: 'INACTIVE' });
    await expect(service.receive(payload, {})).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
