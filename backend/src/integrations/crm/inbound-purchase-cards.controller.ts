import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireApplication } from '../../common/decorators/require-application.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PurchaseCardReceiverService } from './purchase-card-receiver.service';

@ApiTags('Inbound Purchase Cards')
@ApiBearerAuth()
@Controller('inbound-purchase-cards')
@RequireApplication('ADMIN_WEB')
@RequirePermissions('expected_arrivals.view')
export class InboundPurchaseCardsController {
  constructor(private readonly cards: PurchaseCardReceiverService) {}

  @Get()
  @ApiOperation({ summary: 'List CRM-owned Purchase Card projections received by WHS; no inventory or physical receipt implied.' })
  list(@Query('search') search?: string, @Query('take') take?: string, @Query('skip') skip?: string) {
    return this.cards.list({ search, take: take ? Number(take) : undefined, skip: skip ? Number(skip) : undefined });
  }

  @Get(':purchaseCardId')
  @ApiOperation({ summary: 'Get a Purchase Card projection with its product lines and supplier parcel tracking.' })
  detail(@Param('purchaseCardId') purchaseCardId: string) {
    return this.cards.detail(purchaseCardId);
  }
}
