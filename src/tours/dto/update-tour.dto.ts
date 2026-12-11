import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { TravelStyle } from './create-tour.dto';

export class UpdateTourDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  destinationId?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  categoryId?: number;

  @IsOptional()
  @IsString()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @MinLength(2)
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }) =>
    typeof value === 'string'
      ? value.trim().toLowerCase()
      : value,
  )
  @MinLength(2)
  @MaxLength(200)
  @Matches(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    {
      message:
        'slug chỉ được chứa chữ thường, số và dấu gạch ngang.',
    },
  )
  slug?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  durationDays?: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsString({
    message: 'Mã phong cách du lịch phải là chuỗi.',
  })
  @MaxLength(30, {
    message: 'Mã phong cách du lịch không được vượt quá 30 ký tự.',
  })
  @Matches(/^[A-Z][A-Z0-9_]*$/, {
    message: 'Mã phong cách du lịch không hợp lệ.',
  })
  travelStyle?: TravelStyle;

  @IsOptional()
  @IsString()
  cancellationPolicy?: string;
}
