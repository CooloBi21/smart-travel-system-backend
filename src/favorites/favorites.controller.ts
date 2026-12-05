import { Controller, Delete, Get, Param, ParseIntPipe, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { FavoritesService } from './favorites.service';

@Controller('favorites')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CUSTOMER')
export class FavoritesController {
  constructor(private readonly service: FavoritesService) {}
  @Get() list(@CurrentUser() user: AuthenticatedUser) { return this.service.list(user.id); }
  @Get(':tourId') status(@CurrentUser() user: AuthenticatedUser, @Param('tourId', ParseIntPipe) tourId: number) { return this.service.status(user.id, tourId); }
  @Post(':tourId') add(@CurrentUser() user: AuthenticatedUser, @Param('tourId', ParseIntPipe) tourId: number) { return this.service.add(user.id, tourId); }
  @Delete(':tourId') remove(@CurrentUser() user: AuthenticatedUser, @Param('tourId', ParseIntPipe) tourId: number) { return this.service.remove(user.id, tourId); }
}
