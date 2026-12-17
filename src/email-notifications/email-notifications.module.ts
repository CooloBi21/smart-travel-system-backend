import { Module } from '@nestjs/common';
import { EMAIL_PROVIDER } from './email-notification.types';
import { EmailNotificationsService } from './email-notifications.service';
import { MockEmailProvider } from './mock-email.provider';
import { ResendEmailProvider } from './resend-email.provider';
import { ConfigService } from '@nestjs/config';
import { EmailOutboxRepository } from './email-outbox.repository';
import { EmailOutboxWorker } from './email-outbox.worker';

@Module({
  providers: [
    EmailNotificationsService,
    EmailOutboxRepository,
    EmailOutboxWorker,
    MockEmailProvider,
    ResendEmailProvider,
    {
      provide: EMAIL_PROVIDER,
      inject: [ConfigService, MockEmailProvider, ResendEmailProvider],
      useFactory: (
        config: ConfigService,
        mock: MockEmailProvider,
        resend: ResendEmailProvider,
      ) => config.get<string>('EMAIL_PROVIDER')?.trim().toLowerCase() === 'resend' ? resend : mock,
    },
  ],
  exports: [EmailNotificationsService, EmailOutboxRepository],
})
export class EmailNotificationsModule {}
