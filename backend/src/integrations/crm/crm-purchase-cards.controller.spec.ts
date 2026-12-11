import { BadRequestException } from '@nestjs/common';
import { CrmPurchaseCardsController } from './crm-purchase-cards.controller';
import { PurchaseCardEventDto } from './dto/purchase-card.dto';

const payload: PurchaseCardEventDto = {
  contractVersion: '1.0', eventId: 'purchase-card:PC-1:v1', correlationId: 'order:ORD-1',
  sourceSystem: 'ZAYROVI_CRM', occurredAt: '2026-12-11T10:00:00.000Z',
  purchaseCardId: 'PC-1', masterOrderReference: 'ORD-1', customerReference: 'crm-customer-ref',
  destinationWarehouseCode: 'FR-MAIN', sourceLane: 'Z_SOURCING',
  lines: [{ lineReference: 'LINE-1', productName: 'Product', sku: 'SKU-1', orderedQuantity: 1 }],
};

describe('CrmPurchaseCardsController contract headers', () => {
  const receiver = { receive: jest.fn().mockResolvedValue({ businessAck: 'ACCEPTED', outcome: 'CREATED' }) };
  const controller = new CrmPurchaseCardsController(receiver as any);
  const req = { integrationClient: { id: 'crm-client', idempotencyKey: 'card_PC-1' } };

  beforeEach(() => receiver.receive.mockClear());

  it('rejects a mismatched contract version before invoking the receiver', () => {
    expect(() => controller.receive(payload, 'card_PC-1', '2.0', payload.eventId, payload.correlationId, req, '127.0.0.1'))
      .toThrow(BadRequestException);
    expect(receiver.receive).not.toHaveBeenCalled();
  });

  it('rejects event/correlation header drift', () => {
    expect(() => controller.receive(payload, 'card_PC-1', '1.0', 'different-event', payload.correlationId, req, '127.0.0.1'))
      .toThrow(BadRequestException);
    expect(receiver.receive).not.toHaveBeenCalled();
  });

  it('rejects a mismatched idempotency key', () => {
    expect(() => controller.receive(payload, 'other-key', '1.0', payload.eventId, payload.correlationId, req, '127.0.0.1'))
      .toThrow(BadRequestException);
    expect(receiver.receive).not.toHaveBeenCalled();
  });

  it('accepts matching version and correlation headers and passes the stable idempotency key', async () => {
    await controller.receive(payload, 'card_PC-1', '1.0', payload.eventId, payload.correlationId, req, '127.0.0.1');
    expect(receiver.receive).toHaveBeenCalledWith(payload, { apiClientId: 'crm-client', idempotencyKey: 'card_PC-1' }, '127.0.0.1');
  });
});
