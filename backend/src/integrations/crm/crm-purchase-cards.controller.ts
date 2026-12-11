import { Body, Controller, Headers, HttpCode, Ip, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { IntegrationApiGuard } from './integration-api.guard';
import { PurchaseCardEventDto } from './dto/purchase-card.dto';
import { PurchaseCardReceiverService } from './purchase-card-receiver.service';

@ApiTags('integrations')
@Public()
@Controller('integrations/purchase-cards')
export class CrmPurchaseCardsController {
  constructor(private readonly receiver: PurchaseCardReceiverService) {}

  @Post()
  @UseGuards(IntegrationApiGuard)
  @HttpCode(201)
  @ApiOperation({ summary: 'Receive an idempotent ZAYROVI Purchase Card projection; acknowledges warehouse intake only, not physical receipt.' })
  receive(
    @Body() dto: PurchaseCardEventDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: any,
    @Ip() ip: string,
  ) {
    const principal = req.integrationClient;
    if (idempotencyKey && principal) principal.idempotencyKey = idempotencyKey.trim();
    return this.receiver.receive(dto, {
      apiClientId: principal?.id ?? null,
      idempotencyKey: principal?.idempotencyKey ?? null,
    }, ip);
  }
}
