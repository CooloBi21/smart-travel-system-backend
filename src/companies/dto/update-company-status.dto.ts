
import { IsIn } from 'class-validator';

export class UpdateCompanyStatusDto {
  @IsIn(['ACTIVE', 'SUSPENDED'], {
    message: 'Trạng thái chỉ được phép là ACTIVE hoặc SUSPENDED.',
  })
  status!: 'ACTIVE' | 'SUSPENDED';
}
