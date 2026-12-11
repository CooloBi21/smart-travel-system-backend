
import {
  IsString,
  IsOptional,
  IsBoolean,
  MaxLength,
  Matches,
  ValidateIf,
} from 'class-validator';

export class CreateTravelStyleDto {
  @IsString({
    message: 'Mã phong cách phải là chuỗi.',
  })
  @MaxLength(30, {
    message: 'Mã phong cách không được vượt quá 30 ký tự.',
  })
  @Matches(/^[A-Z][A-Z0-9_]*$/, {
    message:
      'Mã phong cách chỉ gồm chữ in hoa, số và dấu gạch dưới, bắt đầu bằng chữ cái.',
  })
  code!: string;

  @IsString({
    message: 'Tên phong cách là bắt buộc.',
  })
  @Matches(/\S/, {
    message: 'Tên phong cách không được để trống.',
  })
  @MaxLength(120, {
    message: 'Tên phong cách không được vượt quá 120 ký tự.',
  })
  name!: string;

  @IsOptional()
  @IsString({
    message: 'Mô tả phải là chuỗi.',
  })
  description?: string | null;

  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean({
    message: 'Trạng thái hoạt động không hợp lệ.',
  })
  isActive?: boolean;
}

export class UpdateTravelStyleDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsString({
    message: 'Tên phong cách phải là chuỗi.',
  })
  @Matches(/\S/, {
    message: 'Tên phong cách không được để trống.',
  })
  @MaxLength(120, {
    message: 'Tên phong cách không được vượt quá 120 ký tự.',
  })
  name?: string;

  @IsOptional()
  @IsString({
    message: 'Mô tả phải là chuỗi.',
  })
  description?: string | null;

  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean({
    message: 'Trạng thái hoạt động không hợp lệ.',
  })
  isActive?: boolean;
}
