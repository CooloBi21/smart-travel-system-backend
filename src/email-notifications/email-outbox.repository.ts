import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';

export type OutboxStatus = 'PENDING' | 'PROCESSING' | 'RETRY_WAIT' | 'ACCEPTED' | 'BLOCKED' | 'FAILED' | 'UNKNOWN';

export interface OutboxPayload {
  kind: 'welcome' | 'booking-confirmation' | 'partner-message';
  idempotencyKey: string;
  to: string;
  fromName: string;
  fromAddress: string;
  subject: string;
  html: string;
  text: string;
}

export interface OutboxItem {
  id: string;
  unique_event_key: string;
  event_type: string;
  user_id: number | null;
  booking_id: number | null;
  effective_recipient: string;
  subject: string;
  immutable_payload: OutboxPayload;
  provider: 'mock' | 'resend';
  test_mode: boolean;
  status: OutboxStatus;
  attempt_count: number;
  first_attempt_at: Date | null;
}

@Injectable()
export class EmailOutboxRepository {
  constructor(private readonly database: DatabaseService) {}

  async enqueue(client: PoolClient, input: {
    eventKey: string;
    eventType: string;
    userId: number | null;
    bookingId?: number | null;
    recipient: string;
    subject: string;
    payload: OutboxPayload;
    provider: 'mock' | 'resend';
    testMode: boolean;
  }): Promise<void> {
    await client.query(`
      INSERT INTO public.email_outbox (
        unique_event_key, event_type, user_id, booking_id,
        effective_recipient, subject, immutable_payload,
        provider, test_mode, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, 'PENDING')
    `, [
      input.eventKey, input.eventType, input.userId, input.bookingId ?? null,
      input.recipient, input.subject, JSON.stringify(input.payload), input.provider, input.testMode,
    ]);
  }

  async claimBatch(limit: number, leaseSeconds: number, token: string): Promise<OutboxItem[]> {
    return this.database.withTransaction(async (client) => {
      await client.query(`
        UPDATE public.email_outbox
        SET status = CASE WHEN first_attempt_at <= NOW() - INTERVAL '24 hours' THEN 'UNKNOWN' ELSE 'RETRY_WAIT' END,
            last_error_code = 'ambiguous_outcome',
            last_error_summary = 'Worker lease expired; delivery outcome requires reconciliation.',
            next_retry_at = CASE WHEN first_attempt_at < NOW() - INTERVAL '24 hours' THEN NULL ELSE NOW() END,
            processing_token = NULL, lease_expires_at = NULL, updated_at = NOW()
        WHERE status = 'PROCESSING' AND lease_expires_at <= NOW()
      `);
      await client.query(`
        UPDATE public.email_outbox
        SET status = 'UNKNOWN', next_retry_at = NULL, updated_at = NOW()
        WHERE status = 'RETRY_WAIT' AND last_error_code = 'ambiguous_outcome'
          AND first_attempt_at <= NOW() - INTERVAL '24 hours'
      `);
      const claimed = await client.query<OutboxItem>(`
        WITH candidates AS (
          SELECT id FROM public.email_outbox
          WHERE status IN ('PENDING', 'RETRY_WAIT')
            AND (status = 'PENDING' OR next_retry_at <= NOW())
            AND attempt_count < 4
          ORDER BY COALESCE(next_retry_at, created_at), id
          LIMIT $1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE public.email_outbox AS outbox
        SET status = 'PROCESSING', processing_token = $2::uuid,
            lease_expires_at = NOW() + ($3::text || ' seconds')::interval,
            attempt_count = attempt_count + 1,
            first_attempt_at = COALESCE(first_attempt_at, NOW()),
            last_attempt_at = NOW(), next_retry_at = NULL, updated_at = NOW()
        FROM candidates
        WHERE outbox.id = candidates.id
        RETURNING outbox.id::text, outbox.unique_event_key, outbox.event_type,
          outbox.user_id, outbox.booking_id, outbox.effective_recipient,
          outbox.subject, outbox.immutable_payload, outbox.provider,
          outbox.test_mode, outbox.status, outbox.attempt_count,
          outbox.first_attempt_at
      `, [limit, token, leaseSeconds]);
      return claimed.rows;
    });
  }

  async markAccepted(id: string, token: string, providerMessageId: string): Promise<boolean> {
    const result = await this.database.query(`
      UPDATE public.email_outbox
      SET status = 'ACCEPTED', provider_message_id = $3, accepted_at = NOW(),
          processing_token = NULL, lease_expires_at = NULL,
          last_error_code = NULL, last_error_summary = NULL, updated_at = NOW()
      WHERE id = $1 AND status = 'PROCESSING' AND processing_token = $2::uuid
    `, [id, token, providerMessageId]);
    return (result.rowCount ?? 0) === 1;
  }

  async markFailure(id: string, token: string, input: {
    status: 'RETRY_WAIT' | 'BLOCKED' | 'FAILED' | 'UNKNOWN';
    errorCode: string;
    summary: string;
    nextRetryAt?: Date;
  }): Promise<boolean> {
    const result = await this.database.query(`
      UPDATE public.email_outbox
      SET status = $3, last_error_code = $4, last_error_summary = $5,
          next_retry_at = $6, processing_token = NULL, lease_expires_at = NULL,
          updated_at = NOW()
      WHERE id = $1 AND status = 'PROCESSING' AND processing_token = $2::uuid
    `, [id, token, input.status, input.errorCode, input.summary, input.nextRetryAt ?? null]);
    return (result.rowCount ?? 0) === 1;
  }

  async retry(id: number): Promise<boolean> {
    const result = await this.database.query(`
      UPDATE public.email_outbox
      SET status = 'PENDING', attempt_count = 0, first_attempt_at = NULL,
          last_attempt_at = NULL, next_retry_at = NULL,
          last_error_code = NULL, last_error_summary = NULL, updated_at = NOW()
      WHERE id = $1 AND status IN ('FAILED', 'BLOCKED')
        AND last_error_code IN ('configuration', 'authentication', 'rate_limit', 'provider_rejected')
        AND processing_token IS NULL
    `, [id]);
    return (result.rowCount ?? 0) === 1;
  }

  async summary() {
    const result = await this.database.query(`
      SELECT status, COUNT(*)::int AS count
      FROM public.email_outbox GROUP BY status
    `);
    return result.rows;
  }

  async list(input: { page: number; pageSize: number; status?: string; type?: string; search?: string }): Promise<{
    rows: Array<{ effective_recipient: string; [key: string]: unknown }>;
    total: number;
  }> {
    const values: unknown[] = [];
    const filters: string[] = [];
    if (input.status) { values.push(input.status); filters.push(`status = $${values.length}`); }
    if (input.type) { values.push(input.type); filters.push(`event_type = $${values.length}`); }
    if (input.search) {
      values.push(`%${input.search.replace(/[\\%_]/g, '\\$&')}%`);
      filters.push(`(effective_recipient ILIKE $${values.length} OR unique_event_key ILIKE $${values.length} OR booking_id::text ILIKE $${values.length})`);
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const total = await this.database.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM public.email_outbox ${where}`, values);
    values.push(input.pageSize, (input.page - 1) * input.pageSize);
    const rows = await this.database.query<{ effective_recipient: string; [key: string]: unknown }>(`
      SELECT id, event_type, unique_event_key, effective_recipient,
        booking_id, status, attempt_count, last_error_code, last_error_summary,
        next_retry_at, created_at, accepted_at,
        (status IN ('FAILED', 'BLOCKED') AND last_error_code IN
          ('configuration', 'authentication', 'rate_limit', 'provider_rejected')) AS retry_eligible
      FROM public.email_outbox ${where}
      ORDER BY created_at DESC, id DESC
      LIMIT $${values.length - 1} OFFSET $${values.length}
    `, values);
    return { rows: rows.rows, total: total.rows[0]?.total ?? 0 };
  }

  async getById(id: number): Promise<{ effective_recipient: string; retry_eligible: boolean; [key: string]: unknown } | null> {
    const result = await this.database.query<{ effective_recipient: string; retry_eligible: boolean; [key: string]: unknown }>(`
      SELECT id, event_type, unique_event_key, effective_recipient,
        booking_id, status, attempt_count, provider, test_mode,
        provider_message_id, last_error_code, last_error_summary,
        next_retry_at, first_attempt_at, last_attempt_at, accepted_at, created_at, updated_at,
        (status IN ('FAILED', 'BLOCKED') AND last_error_code IN
          ('configuration', 'authentication', 'rate_limit', 'provider_rejected')) AS retry_eligible
      FROM public.email_outbox WHERE id = $1
    `, [id]);
    return result.rows[0] ?? null;
  }
}
