import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class LoginDto {
  @IsOptional()
  @IsIn(['CUSTOMER','COMPANY_ADMIN','PLATFORM_ADMIN'])
  portal?: 'CUSTOMER' | 'COMPANY_ADMIN' | 'PLATFORM_ADMIN';

  @IsEmail()
  @MaxLength(255)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(72)
  password!: string;
}