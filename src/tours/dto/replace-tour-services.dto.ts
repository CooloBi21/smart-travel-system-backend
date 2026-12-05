import { Type, Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export const TOUR_SERVICE_CATEGORIES = [
  'HOTEL',
  'RESTAURANT',
  'TRANSPORTATION',
  'ATTRACTION',
  'TOUR_GUIDE',
  'OTHER',
] as const;

export type TourServiceCategory =
  (typeof TOUR_SERVICE_CATEGORIES)[number];

export class TourServiceItemDto {
  @IsString()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @MinLength(1)
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @MaxLength(5000)
  description?: string;

  @IsString()
  @IsIn(TOUR_SERVICE_CATEGORIES)
  category!: TourServiceCategory;

  @IsBoolean()
  isIncluded!: boolean;

  @IsInt()
  @Min(1)
  displayOrder!: number;
}

export class ReplaceTourServicesDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TourServiceItemDto)
  services!: TourServiceItemDto[];
}
