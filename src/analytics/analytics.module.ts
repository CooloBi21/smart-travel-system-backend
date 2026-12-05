import { Module } from '@nestjs/common';

import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { AnalyticsRepository } from './repositories/analytics.repository';
import { DatabaseModule } from '../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { CompaniesModule } from '../companies/companies.module';

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    CompaniesModule,
  ],
  controllers: [
    AnalyticsController,
  ],
  providers: [
    AnalyticsService,
    AnalyticsRepository,
  ],
  exports: [
    AnalyticsService,
  ],
})
export class AnalyticsModule {}
