import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { EmailMessage } from './email-notification.types';
import { EmailOutboxRepository, OutboxItem } from './email-outbox.repository';
import { MockEmailProvider } from './mock-email.provider';
import { ResendEmailProvider, ResendEmailError } from './resend-email.provider';

@Injectable()
export class EmailOutboxWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailOutboxWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private activeTick?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly config: ConfigService,
    private readonly outbox: EmailOutboxRepository,
    private readonly mockProvider: MockEmailProvider,
    private readonly resendProvider: ResendEmailProvider,
  ) {}

  onModuleInit(): void {
    const interval = this.numberConfig('EMAIL_WORKER_INTERVAL_MS', 5000, 1000, 60000);
    this.timer = setInterval(() => { void this.tick(); }, interval);
    this.timer.unref?.();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.activeTick;
  }

  private async tick(): Promise<void> {
    if (this.stopping || this.activeTick || !this.dispatchEnabled()) return;
    this.activeTick = this.processBatch().finally(() => { this.activeTick = undefined; });
    await this.activeTick;
  }

  private async processBatch(): Promise<void> {
    const limit = this.numberConfig('EMAIL_WORKER_BATCH_SIZE', 3, 1, 10);
    const leaseSeconds = this.numberConfig('EMAIL_WORKER_LEASE_SECONDS', 180, 30, 600);
    const token = randomUUID();
    let items: OutboxItem[];
    try {
      items = await this.outbox.claimBatch(limit, leaseSeconds, token);
    } catch {
      this.logger.warn('Email worker could not claim a batch.');
      return;
    }
    await Promise.all(items.map((item) => this.dispatch(item, token)));
  }

  private async dispatch(item: OutboxItem, token: string): Promise<void> {
    const controller = new AbortController();
    const timeout = this.numberConfig('EMAIL_API_TIMEOUT_MS', 5000, 100, 30000);
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const message = item.immutable_payload as EmailMessage;
      const provider = item.provider === 'resend' ? this.resendProvider : this.mockProvider;
      const result = await provider.send(message, controller.signal);
      const messageId = result?.messageId;
      if (!messageId) throw new Error('provider_rejected');
      const updated = await this.outbox.markAccepted(item.id, token, messageId);
      if (!updated) this.logger.warn(`Email worker lost claim before acceptance update id=${item.id}.`);
    } catch (error) {
      const outcome = this.failureOutcome(item, error);
      try {
        const updated = await this.outbox.markFailure(item.id, token, outcome);
        if (!updated) this.logger.warn(`Email worker lost claim before failure update id=${item.id}.`);
      } catch {
        this.logger.error(`Email worker could not persist result id=${item.id}.`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private failureOutcome(item: OutboxItem, error: unknown): {
    status: 'RETRY_WAIT' | 'BLOCKED' | 'FAILED' | 'UNKNOWN';
    errorCode: string;
    summary: string;
    nextRetryAt?: Date;
  } {
    let code = 'ambiguous_outcome';
    let summary = 'Provider outcome could not be confirmed.';
    let definitive = false;
    let retryAfter: string | undefined;
    if (error instanceof ResendEmailError) {
      code = error.category;
      retryAfter = error.retryAfter;
      if (error.category === 'configuration' || error.category === 'authentication') {
        summary = 'Email provider configuration or authentication needs attention.';
        definitive = true;
      } else if (error.category === 'invalid_request') {
        summary = 'Email request was rejected as invalid.';
        definitive = true;
      } else if (error.category === 'rate_limit') {
        summary = 'Email provider rate limit reached.';
        definitive = true;
      } else if (error.category === 'provider' && (error.status ?? 0) < 500) {
        summary = 'Email provider rejected the request.';
        definitive = true;
        code = 'provider_rejected';
      }
    } else if (error instanceof Error && error.message === 'provider_rejected') {
      code = 'provider_rejected';
      summary = 'Email provider response did not include an acceptance identifier.';
      definitive = false;
    }

    const attemptsRemain = item.attempt_count < 4;
    if (!definitive) {
      const age = Date.now() - new Date(item.first_attempt_at ?? Date.now()).getTime();
      if (age >= 24 * 60 * 60 * 1000 || !attemptsRemain) {
        return { status: 'UNKNOWN', errorCode: 'ambiguous_outcome', summary: 'Delivery outcome is unknown; automatic retry stopped.' };
      }
      return {
        status: 'RETRY_WAIT', errorCode: 'ambiguous_outcome', summary,
        nextRetryAt: this.retryTime(item.attempt_count),
      };
    }

    if (code === 'configuration' || code === 'authentication' || code === 'invalid_request') {
      return { status: 'BLOCKED', errorCode: code, summary };
    }
    if (attemptsRemain) {
      return { status: 'RETRY_WAIT', errorCode: code, summary, nextRetryAt: this.retryTime(item.attempt_count, retryAfter) };
    }
    return { status: 'FAILED', errorCode: code, summary };
  }

  private retryTime(attempt: number, retryAfter?: string): Date {
    const delays = [60_000, 5 * 60_000, 15 * 60_000];
    const backoff = Date.now() + delays[Math.min(Math.max(attempt - 1, 0), delays.length - 1)];
    if (!retryAfter) return new Date(backoff);
    const seconds = Number(retryAfter);
    const retryAt = Number.isFinite(seconds)
      ? Date.now() + Math.max(0, seconds) * 1000
      : Date.parse(retryAfter);
    return new Date(Number.isFinite(retryAt) ? Math.max(backoff, retryAt) : backoff);
  }

  private dispatchEnabled(): boolean {
    return this.config.get<string>('EMAIL_ENABLED')?.trim().toLowerCase() === 'true'
      && this.config.get<string>('EMAIL_WORKER_PAUSED')?.trim().toLowerCase() === 'false';
  }

  private numberConfig(key: string, fallback: number, min: number, max: number): number {
    const value = Number(this.config.get<string>(key) ?? fallback);
    return Number.isFinite(value) ? Math.min(Math.max(Math.trunc(value), min), max) : fallback;
  }
}
