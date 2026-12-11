import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../../modules/audit/audit.module';
import { CrmPurchaseCardsController } from './crm-purchase-cards.controller';
import { PurchaseCardReceiverService } from './purchase-card-receiver.service';

@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [CrmPurchaseCardsController],
  providers: [PurchaseCardReceiverService],
  exports: [PurchaseCardReceiverService],
})
export class PurchaseCardIntegrationModule {}
