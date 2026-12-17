import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PaymentsController } from './payments.controller';
import { VnpayController } from './vnpay.controller';
import { PaymentsService } from './payments.service';
import { PaymentsRepository } from './repositories/payments.repository';
import { EmailNotificationsModule } from '../email-notifications/email-notifications.module';

@Module({
  imports: [AuthModule, EmailNotificationsModule],
  controllers: [PaymentsController, VnpayController],
  providers: [
    PaymentsService,
    PaymentsRepository,
  ],
  exports: [PaymentsService, PaymentsRepository],
})
export class PaymentsModule {}
