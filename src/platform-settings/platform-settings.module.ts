import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';

import { DatabaseModule } from '../database/database.module';

import { PlatformSettingsController } from './platform-settings.controller';
import { PlatformSettingsService } from './platform-settings.service';
import { PlatformSettingsRepository } from './repositories/platform-settings.repository';

@Module({
  imports: [
    DatabaseModule,
    PassportModule.register({
      defaultStrategy: 'jwt',
  }),
],
  controllers: [PlatformSettingsController],
  providers: [
    PlatformSettingsService,
    PlatformSettingsRepository,
  ],
  exports: [
    PlatformSettingsService,
    PlatformSettingsRepository,
  ],
})
export class PlatformSettingsModule {}
