
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';

import { TravelStylesController } from './travel-styles.controller';
import { TravelStylesService } from './travel-styles.service';
import { TravelStylesRepository } from './repositories/travel-styles.repository';

@Module({
  imports: [
    AuthModule,
    DatabaseModule,
  ],

  controllers: [
    TravelStylesController,
  ],

  providers: [
    TravelStylesService,
    TravelStylesRepository,
  ],

  exports: [
    TravelStylesService,
    TravelStylesRepository,
  ],
})
export class TravelStylesModule {}
