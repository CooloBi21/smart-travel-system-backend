import { IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class CreateDestinationDto {
  @IsString({ message: 'Tên điểm đến là bắt buộc.' }) @IsNotEmpty({ message: 'Tên điểm đến là bắt buộc.' }) @MaxLength(180, { message: 'Tên điểm đến tối đa 180 ký tự.' }) @Matches(/\S/, { message: 'Tên điểm đến là bắt buộc.' }) name!: string;
  @IsString({ message: 'Slug là bắt buộc.' }) @MaxLength(200, { message: 'Slug tối đa 200 ký tự.' }) @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'Slug là bắt buộc và chỉ gồm chữ thường, số và dấu gạch nối.' }) slug!: string;
  @IsOptional() @IsString() description?: string;
  @IsString({ message: 'Địa danh là bắt buộc.' }) @IsNotEmpty({ message: 'Địa danh là bắt buộc.' }) @MaxLength(180, { message: 'Địa danh tối đa 180 ký tự.' }) @Matches(/\S/, { message: 'Địa danh là bắt buộc.' }) locationName!: string;
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 6 }, { message: 'Vĩ độ là bắt buộc, phải là số và có tối đa 6 chữ số thập phân.' }) @Min(-90, { message: 'Vĩ độ phải nằm trong khoảng -90 đến 90.' }) @Max(90, { message: 'Vĩ độ phải nằm trong khoảng -90 đến 90.' }) latitude!: number;
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 6 }, { message: 'Kinh độ là bắt buộc, phải là số và có tối đa 6 chữ số thập phân.' }) @Min(-180, { message: 'Kinh độ phải nằm trong khoảng -180 đến 180.' }) @Max(180, { message: 'Kinh độ phải nằm trong khoảng -180 đến 180.' }) longitude!: number;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED']) status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
}

export class UpdateDestinationDto {
  @IsOptional() @IsString({ message: 'Tên điểm đến phải là văn bản.' }) @IsNotEmpty({ message: 'Tên điểm đến là bắt buộc.' }) @MaxLength(180, { message: 'Tên điểm đến tối đa 180 ký tự.' }) @Matches(/\S/, { message: 'Tên điểm đến là bắt buộc.' }) name?: string;
  @IsOptional() @IsString({ message: 'Slug phải là văn bản.' }) @MaxLength(200, { message: 'Slug tối đa 200 ký tự.' }) @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'Slug chỉ gồm chữ thường, số và dấu gạch nối.' }) slug?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString({ message: 'Địa danh phải là văn bản.' }) @IsNotEmpty({ message: 'Địa danh là bắt buộc.' }) @MaxLength(180, { message: 'Địa danh tối đa 180 ký tự.' }) @Matches(/\S/, { message: 'Địa danh là bắt buộc.' }) locationName?: string;
  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 6 }, { message: 'Vĩ độ phải là số và có tối đa 6 chữ số thập phân.' }) @Min(-90, { message: 'Vĩ độ phải nằm trong khoảng -90 đến 90.' }) @Max(90, { message: 'Vĩ độ phải nằm trong khoảng -90 đến 90.' }) latitude?: number;
  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 6 }, { message: 'Kinh độ phải là số và có tối đa 6 chữ số thập phân.' }) @Min(-180, { message: 'Kinh độ phải nằm trong khoảng -180 đến 180.' }) @Max(180, { message: 'Kinh độ phải nằm trong khoảng -180 đến 180.' }) longitude?: number;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED']) status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
}
