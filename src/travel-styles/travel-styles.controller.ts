
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
} from '@nestjs/common';

import { TravelStylesService } from './travel-styles.service';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';

import {
  CreateTravelStyleDto,
  UpdateTravelStyleDto,
} from './dto/travel-style.dto';

@Controller('travel-styles')
export class TravelStylesController {
  constructor(
    private readonly travelStylesService: TravelStylesService,
  ) {}

  @Get()
  getAllActive() {
    return this.travelStylesService.getAllActive();
  }

  @Get('display')
  async getDisplayCatalog() {
    const styles = await this.travelStylesService.getAll();
    return styles.map(({ code, name, isActive }) => ({ code, name, isActive }));
  }

  @Get('admin')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('PLATFORM_ADMIN')
  getAdminList() {
    return this.travelStylesService.getAll();
  }

  @Get('admin/:code')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('PLATFORM_ADMIN')
  getAdminDetail(
    @Param('code') code: string,
  ) {
    return this.travelStylesService.getByCode(code);
  }

  @Post('admin')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('PLATFORM_ADMIN')
  create(
    @Body() dto: CreateTravelStyleDto,
  ) {
    return this.travelStylesService.createAdmin(dto);
  }

  @Patch('admin/:code')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('PLATFORM_ADMIN')
  update(
    @Param('code') code: string,
    @Body() dto: UpdateTravelStyleDto,
  ) {
    return this.travelStylesService.updateAdmin(code, dto);
  }

  @Delete('admin/:code')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('PLATFORM_ADMIN')
  remove(
    @Param('code') code: string,
  ) {
    return this.travelStylesService.removeAdmin(code);
  }
}
