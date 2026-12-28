import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PoolClient } from 'pg';
import { bookingConfirmationTemplate, BookingConfirmationData, welcomeEmailTemplate, escapeHtml } from './email-templates';
import { EmailOutboxRepository, OutboxPayload } from './email-outbox.repository';

interface WelcomeEmailInput {
  userId: number;
  email: string;
  fullName: string;
}

@Injectable()
export class EmailNotificationsService {
  constructor(
    private readonly config: ConfigService,
    private readonly outbox: EmailOutboxRepository,
  ) {}

  async enqueueWelcome(client: PoolClient, input: WelcomeEmailInput): Promise<void> {
    if (!this.captureEnabled()) return;
    const template = welcomeEmailTemplate({
      fullName: input.fullName,
      email: input.email,
      websiteUrl: this.getWebsiteUrl(),
    });
    await this.enqueue(client, {
      eventKey: `welcome:${input.userId}`,
      eventType: 'WELCOME',
      userId: input.userId,
      template,
      actualRecipient: input.email,
    });
  }

  async enqueueBookingConfirmation(client: PoolClient, bookingId: number): Promise<void> {
    if (!this.captureEnabled()) return;
    if (!Number.isInteger(bookingId) || bookingId <= 0) throw new Error('Invalid booking email event.');
    const result = await client.query<BookingConfirmationData & { recipient: string; userId: number }>(
      `SELECT b.id AS "bookingId", b.user_id AS "userId", b.contact_name AS "customerName",
              u.email AS recipient, t.title AS "tourName", c.name AS "companyName",
              d.name AS "destinationName", td.departure_date::text AS "departureDate",
              t.duration_days AS "durationDays", b.guest_count AS "guestCount",
              (b.unit_price * b.guest_count)::float8 AS "totalAmount",
              p.payment_method AS "paymentMethod", p.paid_at AS "paidAt"
       FROM public.bookings b
       JOIN public.users u ON u.id = b.user_id
       JOIN public.tour_departures td ON td.id = b.tour_departure_id
       JOIN public.tours t ON t.id = td.tour_id
       JOIN public.companies c ON c.id = t.company_id
       JOIN public.destinations d ON d.id = t.destination_id
       JOIN public.payments p ON p.booking_id = b.id
       WHERE b.id = $1 AND p.status = 'SUCCESS'
         AND p.payment_method IN ('SIMULATED', 'VNPAY')
         AND b.status IN ('CONFIRMED', 'COMPLETED')
       ORDER BY p.paid_at DESC NULLS LAST, p.id DESC LIMIT 1`,
      [bookingId],
    );
    const booking = result.rows[0];
    if (!booking?.recipient || !booking.paidAt) throw new Error('Confirmed booking email context is unavailable.');
    const template = bookingConfirmationTemplate({ ...booking, bookingUrl: this.getBookingUrl() });
    await this.enqueue(client, {
      eventKey: `booking-confirmation:${bookingId}`,
      eventType: 'BOOKING_CONFIRMATION',
      userId: booking.userId,
      bookingId,
      template,
      actualRecipient: booking.recipient,
    });
  }

  async enqueuePartnerMessage(client: PoolClient, input: {
    eventKey: string; eventType: 'PARTNER_APPROVED'|'PARTNER_NEED_INFO'|'PARTNER_REJECTED'|'PARTNER_CONTACT';
    recipient: string; companyName: string; subject: string; message: string; activationToken?: string;
  }) {
    if (!this.captureEnabled()) throw new ServiceUnavailableException('Email chưa được cấu hình; chưa lưu quyết định.');
    const host = this.config.get<string>('DB_HOST')?.trim().toLowerCase();
    const localTest = this.config.get<string>('DB_TARGET_NAME') === 'smart_travel_system_v2_data03_test'
      && ['localhost','127.0.0.1','::1'].includes(host ?? '');
    if (!localTest && (this.isTestMode() || this.config.get<string>('EMAIL_PROVIDER')?.trim().toLowerCase() !== 'resend'))
      throw new ServiceUnavailableException('Email đối tác phải gửi đến người nhận thực tế; chế độ TEST không được dùng ngoài LOCAL TEST.');
    const url = input.activationToken ? new URL('/partner-activate',this.getWebsiteUrl()) : null;
    if (url && !localTest && url.protocol !== 'https:') throw new ServiceUnavailableException('FRONTEND_URL phải là HTTPS.');
    if (url) url.hash = 'token='+input.activationToken;
    const text = 'Kính gửi '+input.companyName+',\n\n'+input.message+(url?'\n\nKích hoạt tài khoản: '+url.toString():'')+'\n\nTrân trọng, Smart Travel System';
    const html = '<h2>Smart Travel System</h2><p>Kính gửi '+escapeHtml(input.companyName)+',</p><p>'+escapeHtml(input.message).replace(/\n/g,'<br>')+'</p>'
      +(url?'<p><a href="'+escapeHtml(url.toString())+'">Kích hoạt tài khoản đối tác</a></p>':'')+'<p>Trân trọng, Smart Travel System</p>';
    await this.enqueue(client,{eventKey:input.eventKey,eventType:input.eventType,userId:null,actualRecipient:input.recipient,
      template:{kind:'partner-message',subject:input.subject,text,html}});
  }

  private async enqueue(client: PoolClient, input: {
    eventKey: string;
    eventType: string;
    userId: number | null;
    bookingId?: number;
    template: ReturnType<typeof welcomeEmailTemplate>;
    actualRecipient: string;
  }): Promise<void> {
    const testMode = this.isTestMode();
    const recipient = testMode ? this.config.get<string>('EMAIL_TEST_RECIPIENT')?.trim() : input.actualRecipient;
    if (!recipient || !this.isValidEmail(recipient)) throw new Error('Email recipient configuration is invalid.');
    const provider = (this.config.get<string>('EMAIL_PROVIDER')?.trim().toLowerCase() || 'mock');
    if (provider !== 'mock' && provider !== 'resend') throw new Error('Email provider configuration is invalid.');
    const fromAddress = this.config.get<string>('EMAIL_FROM_ADDRESS')?.trim() || '';
    if (!this.isValidEmail(fromAddress)) throw new Error('Email sender configuration is invalid.');
    const fromName = this.config.get<string>('EMAIL_FROM_NAME')?.trim() || 'Smart Travel System';
    if (/[\r\n]/.test(fromName)) throw new Error('Email sender configuration is invalid.');
    const payload: OutboxPayload = {
      kind: input.template.kind,
      idempotencyKey: this.providerIdempotencyKey(input.eventKey),
      to: recipient,
      fromName,
      fromAddress,
      subject: testMode ? `[TEST] ${input.template.subject}` : input.template.subject,
      html: input.template.html,
      text: input.template.text,
    };
    await this.outbox.enqueue(client, {
      eventKey: input.eventKey,
      eventType: input.eventType,
      userId: input.userId,
      bookingId: input.bookingId,
      recipient,
      subject: payload.subject,
      payload,
      provider,
      testMode,
    });
  }

  private captureEnabled(): boolean {
    return this.config.get<string>('EMAIL_ENABLED')?.trim().toLowerCase() === 'true';
  }

  private providerIdempotencyKey(eventKey: string): string {
    const namespace = this.config.get<string>('EMAIL_IDEMPOTENCY_NAMESPACE')?.trim().toLowerCase();
    if (!namespace || !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(namespace)) {
      throw new Error('Email idempotency namespace is invalid.');
    }
    const target = this.config.get<string>('DB_TARGET_NAME')?.trim();
    const host = this.config.get<string>('DB_HOST')?.trim().toLowerCase();
    const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
    if (target === 'smart_travel_system_v2_data03_test' && localHosts.has(host ?? '') && namespace !== 'local-test') {
      throw new Error('Email idempotency namespace does not match LOCAL TEST.');
    }
    if (target === 'smart_travel_system_v2' && host && !localHosts.has(host) && namespace !== 'cloud-demo') {
      throw new Error('Email idempotency namespace does not match CLOUD.');
    }
    return `${namespace}:${eventKey}`;
  }

  private isTestMode(): boolean {
    return (this.config.get<string>('EMAIL_TEST_MODE')?.trim().toLowerCase() || 'true') !== 'false';
  }

  private isValidEmail(value: string): boolean {
    return value.length <= 254 && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value) && !/[\r\n]/.test(value);
  }

  private getWebsiteUrl(): string {
    const configured = this.config.get<string>('FRONTEND_URL')?.trim() || 'http://localhost:5173';
    try {
      const url = new URL(configured);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return 'http://localhost:5173';
      return url.origin;
    } catch {
      return 'http://localhost:5173';
    }
  }

  private getBookingUrl(): string {
    return new URL('/my-bookings', this.getWebsiteUrl()).toString();
  }
}
