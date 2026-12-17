import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailMessage, EmailProvider, EmailProviderResult } from './email-notification.types';

const RESEND_EMAILS_ENDPOINT = 'https://api.resend.com/emails';

export class ResendEmailError extends Error {
  constructor(
    readonly category: 'configuration' | 'authentication' | 'rate_limit' | 'invalid_request' | 'provider' | 'network',
    readonly status?: number,
    readonly retryAfter?: string,
  ) {
    super(`Resend request failed (${category}${status ? `, HTTP ${status}` : ''}).`);
    this.name = 'ResendEmailError';
  }
}

@Injectable()
export class ResendEmailProvider implements EmailProvider {
  constructor(private readonly config: ConfigService) {}

  async send(message: EmailMessage, signal?: AbortSignal): Promise<EmailProviderResult> {
    const apiKey = this.config.get<string>('EMAIL_API_KEY')?.trim();
    const fromAddress = message.fromAddress.trim();
    const fromName = message.fromName.trim();

    if (!apiKey) throw new ResendEmailError('configuration');
    if (!this.isSafeAddress(message.to) || !this.isSafeAddress(fromAddress)
      || !fromName || /[\r\n]/.test(fromName)
      || !message.idempotencyKey || /[\r\n]/.test(message.idempotencyKey)) {
      throw new ResendEmailError('invalid_request');
    }

    let response: Response;
    try {
      response = await fetch(RESEND_EMAILS_ENDPOINT, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': message.idempotencyKey,
        },
        body: JSON.stringify({
          from: `${fromName} <${fromAddress}>`,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          text: message.text,
        }),
      });
    } catch {
      throw new ResendEmailError('network');
    }

    if (!response.ok) {
      const category = response.status === 401 || response.status === 403
        ? 'authentication'
        : response.status === 429
          ? 'rate_limit'
          : response.status >= 400 && response.status < 500
            ? 'invalid_request'
            : 'provider';
      throw new ResendEmailError(category, response.status, response.headers.get('retry-after') ?? undefined);
    }

    let result: unknown;
    try {
      result = await response.json();
    } catch {
      throw new ResendEmailError('provider', response.status);
    }
    const messageId = typeof result === 'object' && result !== null && 'id' in result
      ? (result as { id?: unknown }).id
      : undefined;
    if (typeof messageId !== 'string' || messageId.length === 0) {
      throw new ResendEmailError('provider', response.status);
    }

    return { messageId };
  }

  private isSafeAddress(value: string): boolean {
    return value.length <= 254
      && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value)
      && !/[\r\n]/.test(value);
  }
}
