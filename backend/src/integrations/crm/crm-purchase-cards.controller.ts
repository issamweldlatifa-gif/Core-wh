import { BadRequestException, Body, Controller, Headers, HttpCode, Ip, Post, Req, UseGuards } from '@nestjs/common';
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
    @Headers('x-contract-version') contractVersion: string | undefined,
    @Headers('x-event-id') eventId: string | undefined,
    @Headers('x-correlation-id') correlationId: string | undefined,
    @Req() req: any,
    @Ip() ip: string,
  ) {
    if (contractVersion !== dto.contractVersion || contractVersion !== '1.0') {
      throw new BadRequestException({ code: 'UNSUPPORTED_CONTRACT_VERSION', message: 'Header and body contract versions must match a supported version.' });
    }
    if (!eventId || eventId !== dto.eventId || !correlationId || correlationId !== dto.correlationId) {
      throw new BadRequestException({ code: 'INTEGRATION_CORRELATION_MISMATCH', message: 'Event and correlation headers must match the payload.' });
    }
    if (idempotencyKey !== `card_${dto.purchaseCardId}`) {
      throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_MISMATCH', message: 'Idempotency-Key must be the stable key for this Purchase Card ID.' });
    }
    const principal = req.integrationClient;
    if (idempotencyKey && principal) principal.idempotencyKey = idempotencyKey.trim();
    return this.receiver.receive(dto, {
      apiClientId: principal?.id ?? null,
      idempotencyKey: principal?.idempotencyKey ?? null,
    }, ip);
  }
}
