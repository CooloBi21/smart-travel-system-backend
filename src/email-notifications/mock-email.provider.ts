import { Injectable, Logger } from '@nestjs/common';
import { EmailMessage, EmailProvider } from './email-notification.types';
import { createHash } from 'node:crypto';

@Injectable()
export class MockEmailProvider implements EmailProvider {
  private readonly logger = new Logger(MockEmailProvider.name);

  async send(message: EmailMessage): Promise<{ messageId: string }> {
    this.logger.log(`Mock email accepted kind=${message.kind}`);
    const suffix = createHash('sha256').update(message.idempotencyKey).digest('hex').slice(0, 20);
    return { messageId: `mock_${suffix}` };
  }
}
