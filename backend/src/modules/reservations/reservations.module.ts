import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AvailabilityService } from './availability.service';
import { ReservationsController } from './reservations.controller';
import { ReservationsService } from './reservations.service';

@Module({
  imports: [AuditModule],
  controllers: [ReservationsController],
  providers: [ReservationsService, AvailabilityService],
  exports: [ReservationsService],
})
export class ReservationsModule {}
