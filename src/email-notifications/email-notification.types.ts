export type EmailKind = 'welcome' | 'booking-confirmation' | 'partner-message';

export interface EmailMessage {
  kind: EmailKind;
  idempotencyKey: string;
  to: string;
  fromName: string;
  fromAddress: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailProvider {
  send(message: EmailMessage, signal?: AbortSignal): Promise<EmailProviderResult | void>;
}

export interface EmailProviderResult {
  messageId: string;
}

export const EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER');
