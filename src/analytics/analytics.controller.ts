import {
  Controller,
  Get,
  UseGuards,
} from '@nestjs/common';

import { AnalyticsService } from './analytics.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentCompany } from '../companies/decorators/current-company.decorator';
import { ActiveCompanyGuard } from '../companies/guards/active-company.guard';

@Controller('analytics')
@UseGuards(
  JwtAuthGuard,
  RolesGuard,
)
export class AnalyticsController {
  constructor(
    private readonly analyticsService: AnalyticsService,
  ) {}

  @Get('platform')
  @Roles('PLATFORM_ADMIN')
  async getPlatformAnalytics() {
    return this.analyticsService.getPlatformAnalytics();
  }

  @Get('company')
  @UseGuards(ActiveCompanyGuard)
  @Roles('COMPANY_ADMIN')
  async getCompanyAnalytics(
    @CurrentCompany() company: { id: number },
  ) {
    return this.analyticsService.getCompanyAnalytics(
      company.id,
    );
  }

  @Get('platform/forecast')
  @Roles('PLATFORM_ADMIN')
  getPlatformForecast() {
    return this.analyticsService.getPlatformForecast();
  }

  @Get('company/forecast')
  @UseGuards(ActiveCompanyGuard)
  @Roles('COMPANY_ADMIN')
  getCompanyForecast(@CurrentCompany() company: { id: number }) {
    return this.analyticsService.getCompanyForecast(company.id);
  }
}
