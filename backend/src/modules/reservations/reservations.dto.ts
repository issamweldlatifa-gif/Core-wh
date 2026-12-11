import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsDateString, IsInt, IsOptional, IsString, MaxLength, Min, ValidateNested } from 'class-validator';

export class ReservationLineDto {
  @IsString() @MaxLength(160)
  sku!: string;

  @Type(() => Number) @IsInt() @Min(1)
  quantity!: number;
}

export class CreateReservationDto {
  @IsString() @MaxLength(200)
  idempotencyKey!: string;

  @IsString() @MaxLength(160)
  masterOrderReference!: string;

  @IsString() @MaxLength(160)
  fulfillmentGroupRef!: string;

  @IsString() @MaxLength(80)
  warehouseCode!: string;

  @IsOptional() @IsDateString()
  expiresAt?: string;

  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => ReservationLineDto)
  lines!: ReservationLineDto[];
}

export class ReleaseReservationDto {
  @IsOptional() @IsString() @MaxLength(500)
  reason?: string;
}
