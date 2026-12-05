import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

const optionalNumber = ({ value }: { value: unknown }) =>
  value === '' || value === null || value === undefined
    ? null
    : Number(value);

export class UpdatePreferencesDto {
  @IsOptional()
  @Transform(optionalNumber)
  @IsInt()
  @Min(1)
  preferredCategoryId?: number | null;

  @IsOptional()
  @Transform(optionalNumber)
  @IsInt()
  @Min(1)
  preferredDestinationId?: number | null;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  budgetMin!: number;

  @IsOptional()
  @Transform(optionalNumber)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  budgetMax?: number | null;

  @IsOptional()
  @Transform(optionalNumber)
  @IsInt()
  @Min(1)
  @Max(365)
  preferredDurationDays?: number | null;

  @IsOptional()
  @IsIn(['BEACH', 'CULTURE', 'EXPLORE', 'RELAX', 'ADVENTURE', null])
  travelStyle?: string | null;

  @IsOptional()
  @IsIn(['SOLO', 'COUPLE', 'FAMILY', 'FRIENDS', 'GROUP', null])
  travelWith?: string | null;
}
