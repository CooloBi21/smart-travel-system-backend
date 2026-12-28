import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class PartnerApplicationDto {
  @IsString() @MinLength(2) @MaxLength(255) companyName!: string;
  @IsString() @Matches(/^[0-9]{10}(-[0-9]{3})?$/) taxCode!: string;
  @IsString() @MinLength(2) @MaxLength(150) representative!: string;
  @IsString() @Matches(/^[0-9+().\s-]{8,30}$/) phone!: string;
  @IsString() @MinLength(5) @MaxLength(500) address!: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
}
export class PartnerDecisionDto {
  @IsIn(['APPROVED','NEED_INFO','REJECTED']) status!: 'APPROVED' | 'NEED_INFO' | 'REJECTED';
  @IsString() @MaxLength(2000) note!: string;
}
export class PartnerActivationDto {
  @IsString() @Matches(/^[a-f0-9]{64}$/) token!: string;
  @IsString() @MinLength(8) @MaxLength(72) password!: string;
}
export class PartnerAccountActivationDto {
  @IsString() @MinLength(8) @MaxLength(72) password!: string;
}
export class PartnerContactDto {
  @IsIn(['CONTACT','REMINDER','WARNING']) category!: 'CONTACT' | 'REMINDER' | 'WARNING';
  @IsString() @MinLength(2) @MaxLength(150) subject!: string;
  @IsString() @MinLength(2) @MaxLength(3000) message!: string;
}
