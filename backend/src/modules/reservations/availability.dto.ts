import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

/**
 * `?skus=SKU-A,SKU-B` — a repeated query param and a comma-separated list both
 * arrive as strings, so the transform accepts either shape (`?skus=A&skus=B`
 * gives an array already, `?skus=A,B` gives one string). Doing this here rather
 * than in the controller keeps the validation honest: an empty or malformed list
 * is a 400 with the standard envelope, not a silent empty report.
 */
function toSkuArray(value: unknown): string[] {
  const parts = Array.isArray(value) ? value : [value];
  return parts
    .flatMap((part) => (typeof part === 'string' ? part.split(',') : []))
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Comma-separated SKUs, e.g. `?skus=SKU-XL-BLUE,SKU-S-RED`. */
export class AvailabilityQueryDto {
  @IsString() @MaxLength(80)
  @Matches(/^[A-Za-z0-9_-]+$/, {
    message: 'warehouseCode must be a plain warehouse code, e.g. WHS-TN',
  })
  warehouseCode!: string;

  @Transform(({ value }) => toSkuArray(value))
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200)
  @IsString({ each: true }) @MaxLength(160, { each: true })
  skus!: string[];
}
