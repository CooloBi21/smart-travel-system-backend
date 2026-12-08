import {
  Controller,
  Get,
  Post, Patch, Delete, Body, Param, ParseIntPipe, UseGuards,
} from '@nestjs/common';

import { DestinationsService } from './destinations.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CreateDestinationDto, UpdateDestinationDto } from './dto/destination.dto';

@Controller('destinations')
export class DestinationsController {
  constructor(
    private readonly destinationsService: DestinationsService,
  ) {}

  @Get()
  async getAllActive() {
    return this.destinationsService.getAllActive();
  }

  @Get('admin') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('PLATFORM_ADMIN')
  getAdminList() { return this.destinationsService.getAll(); }

  @Get('admin/:id') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('PLATFORM_ADMIN')
  getAdminDetail(@Param('id', ParseIntPipe) id: number) { return this.destinationsService.getById(id); }

  @Post('admin') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('PLATFORM_ADMIN')
  create(@Body() dto: CreateDestinationDto) { return this.destinationsService.createAdmin(dto); }

  @Patch('admin/:id') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('PLATFORM_ADMIN')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateDestinationDto) { return this.destinationsService.updateAdmin(id, dto); }

  @Delete('admin/:id') @UseGuards(JwtAuthGuard, RolesGuard) @Roles('PLATFORM_ADMIN')
  remove(@Param('id', ParseIntPipe) id: number) { return this.destinationsService.removeAdmin(id); }
}
