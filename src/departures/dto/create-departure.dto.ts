import {
  IsDateString,
  IsInt,
  IsNumber,
  Matches,
  Min,
} from 'class-validator';

export class CreateDepartureDto {
  @IsDateString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  departureDate!: string;

  @IsNumber()
  @Min(0)
  pricePerPerson!: number;

  @IsInt()
  @Min(1)
  capacity!: number;
}
