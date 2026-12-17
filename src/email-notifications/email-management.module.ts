import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { EmailNotificationsModule } from './email-notifications.module';
import { EmailManagementController } from './email-management.controller';
import { EmailManagementService } from './email-management.service';

@Module({
  imports: [AuthModule, EmailNotificationsModule],
  controllers: [EmailManagementController],
  providers: [EmailManagementService],
})
export class EmailManagementModule {}
