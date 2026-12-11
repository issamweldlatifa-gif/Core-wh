import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMinSize, IsArray, IsDateString, IsIn, IsInt, IsOptional, IsString, MaxLength, Min, Max, MinLength, ValidateNested } from 'class-validator';

export class PurchaseCardLineDto {
  @ApiProperty({ example: 'LINE-001' })
  @IsString() @MinLength(1) @MaxLength(160)
  lineReference!: string;

  @ApiProperty({ example: 'linen shirt' })
  @IsString() @MinLength(1) @MaxLength(300)
  productName!: string;

  @ApiPropertyOptional({ example: 'SKU-XL-BLUE' })
  @IsOptional() @IsString() @MaxLength(160)
  sku?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(160)
  productReference?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(200)
  variant?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(120)
  color?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(80)
  size?: string | null;

  @ApiProperty({ example: 2, minimum: 1, maximum: 100000 })
  @IsInt() @Min(1) @Max(100000)
  orderedQuantity!: number;
}

/** WHS-side projection of a ZAYROVI Purchase Card; no prices or customer PII. */
export class PurchaseCardParcelDto {
  @ApiProperty({ example: 'PARCEL-001' })
  @IsString() @MinLength(1) @MaxLength(160)
  parcelCode!: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(160)
  carrier?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(200)
  trackingNumber?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(2048)
  trackingUrl?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(80)
  status?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(40)
  warehouseCode?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsDateString()
  shippedAt?: string | null;
}

export class PurchaseCardEventDto {
  @ApiProperty({ example: '1.0', description: 'Version of the ZAYROVI ↔ WHS Purchase Card contract.' })
  @IsString() @IsIn(['1.0'])
  contractVersion!: '1.0';

  @ApiProperty({ example: 'purchase-card:pc_123:v1' })
  @IsString() @MinLength(1) @MaxLength(200)
  eventId!: string;

  @ApiProperty({ example: 'order:ord_123' })
  @IsString() @MinLength(1) @MaxLength(200)
  correlationId!: string;

  @ApiProperty({ example: 'ZAYROVI_CRM' })
  @IsString() @IsIn(['ZAYROVI_CRM'])
  sourceSystem!: 'ZAYROVI_CRM';

  @ApiProperty({ example: '2026-12-11T12:00:00.000Z' })
  @IsDateString()
  occurredAt!: string;

  @ApiProperty({ example: 'purchase_01J...' })
  @IsString() @MinLength(1) @MaxLength(160)
  purchaseCardId!: string;

  @ApiProperty({ example: 'AYR-123456' })
  @IsString() @MinLength(1) @MaxLength(160)
  masterOrderReference!: string;

  @ApiProperty({ example: 'CUST-REF-4812', description: 'CRM-owned opaque customer reference only.' })
  @IsString() @MinLength(1) @MaxLength(160)
  customerReference!: string;

  @ApiProperty({ example: 'FR-MAIN' })
  @IsString() @MinLength(1) @MaxLength(40)
  destinationWarehouseCode!: string;

  @ApiProperty({ enum: ['Z_LENS', 'Z_AYWEBS', 'Z_SOURCING', 'MANUAL_SUPPLIER_LINK', 'UNRESOLVED'] })
  @IsString() @IsIn(['Z_LENS', 'Z_AYWEBS', 'Z_SOURCING', 'MANUAL_SUPPLIER_LINK', 'UNRESOLVED'])
  sourceLane!: 'Z_LENS' | 'Z_AYWEBS' | 'Z_SOURCING' | 'MANUAL_SUPPLIER_LINK' | 'UNRESOLVED';

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(200)
  supplierName?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(2048)
  supplierUrl?: string | null;

  @ApiProperty({ type: [PurchaseCardLineDto] })
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => PurchaseCardLineDto)
  lines!: PurchaseCardLineDto[];

  @ApiPropertyOptional({ type: [PurchaseCardParcelDto] })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => PurchaseCardParcelDto)
  parcels?: PurchaseCardParcelDto[];
}
