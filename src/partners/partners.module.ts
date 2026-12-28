import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { EmailNotificationsModule } from '../email-notifications/email-notifications.module';
import { PartnersController } from './partners.controller';
import { PartnersService } from './partners.service';
@Module({imports:[AuthModule,EmailNotificationsModule],controllers:[PartnersController],providers:[PartnersService]})
export class PartnersModule {}
