import {
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateCategoryDto {
  @IsString({ message: 'Mã danh mục là bắt buộc.' })
  @IsNotEmpty({ message: 'Mã danh mục là bắt buộc.' })
  @MaxLength(50)
  code!: string;

  @IsString({ message: 'Tên danh mục là bắt buộc.' })
  @IsNotEmpty({ message: 'Tên danh mục là bắt buộc.' })
  @MaxLength(150)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}
