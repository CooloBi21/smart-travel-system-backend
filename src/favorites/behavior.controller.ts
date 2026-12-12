import { BadRequestException, Body, Controller, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { FavoritesRepository } from './favorites.repository';

class BehaviorDto {
  @IsIn(['VIEW', 'SEARCH']) action!: 'VIEW' | 'SEARCH';
  @IsOptional() @IsInt() @Min(1) tourId?: number;
}

@Controller('behavior')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CUSTOMER')
export class BehaviorController {
  constructor(private readonly repository: FavoritesRepository) {}

  @Post()
  async record(@CurrentUser() user: AuthenticatedUser, @Body() dto: BehaviorDto) {
    if ((dto.action === 'VIEW' && !dto.tourId) || (dto.action === 'SEARCH' && dto.tourId !== undefined)) {
      throw new BadRequestException('Invalid behavior event');
    }
    await this.repository.logBehavior(user.id, dto.tourId ?? null, dto.action);
    return { accepted: true };
  }
}
