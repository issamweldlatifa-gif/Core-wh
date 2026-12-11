import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireApplication } from '../../common/decorators/require-application.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AvailabilityQueryDto } from './availability.dto';
import { AvailabilityService } from './availability.service';
import { CreateReservationDto, ReleaseReservationDto } from './reservations.dto';
import { ReservationsService } from './reservations.service';

@ApiTags('Inventory Reservations')
@ApiBearerAuth()
@Controller('inventory-reservations')
@RequireApplication('ADMIN_WEB')
export class ReservationsController {
  constructor(
    private readonly reservations: ReservationsService,
    private readonly availability: AvailabilityService,
  ) {}

  @Get('availability')
  @RequirePermissions('inventory.view')
  @ApiOperation({
    summary:
      'Per-SKU availability in a warehouse, computed with the exact predicate the reservation endpoint uses. A snapshot, not a promise: the reservation call is still the only authority.',
  })
  getAvailability(@Query() query: AvailabilityQueryDto) {
    return this.availability.forSkus(query.warehouseCode, query.skus);
  }

  @Post()
  @RequirePermissions('inventory.manage')
  @ApiOperation({ summary: 'Atomically reserve physically stored ArticleUnits; repeated idempotency key returns the same reservation.' })
  create(@Body() body: CreateReservationDto, @Req() req: any) {
    return this.reservations.create(body, String(req.user?.id ?? req.user?.sub ?? 'unknown'));
  }

  @Get(':id')
  @RequirePermissions('inventory.view')
  @ApiOperation({ summary: 'Read a reservation and its per-unit allocations.' })
  detail(@Param('id') id: string) {
    return this.reservations.detail(id);
  }

  @Post(':id/release')
  @RequirePermissions('inventory.manage')
  @ApiOperation({ summary: 'Release held units; consumed units remain allocated and audited.' })
  release(@Param('id') id: string, @Body() body: ReleaseReservationDto, @Req() req: any) {
    return this.reservations.release(id, body?.reason, String(req.user?.id ?? req.user?.sub ?? 'unknown'));
  }
}
