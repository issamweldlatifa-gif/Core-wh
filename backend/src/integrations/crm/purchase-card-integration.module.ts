import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../../modules/audit/audit.module';
import { CrmPurchaseCardsController } from './crm-purchase-cards.controller';
import { PurchaseCardReceiverService } from './purchase-card-receiver.service';
import { InboundPurchaseCardsController } from './inbound-purchase-cards.controller';

@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [CrmPurchaseCardsController, InboundPurchaseCardsController],
  providers: [PurchaseCardReceiverService],
  exports: [PurchaseCardReceiverService],
})
export class PurchaseCardIntegrationModule {}
