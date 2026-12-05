import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';

export type GatewayOutcome = 'APPLIED' | 'NO_CHANGE' | 'EXCEPTION' | 'UNRESOLVED';
export type ExceptionType = 'LATE_SUCCESS' | 'DUPLICATE_EXTERNAL_SUCCESS' | 'VERIFIED_SUCCESS_BOOKING_INELIGIBLE';

export interface VerifiedGatewayEvent {
  paymentId: number;
  provider: 'VNPAY';
  environment: 'SANDBOX' | 'PRODUCTION';
  merchantId: string;
  source: 'IPN' | 'QUERYDR';
  merchantReference: string;
  gatewayTransactionNumber: string;
  responseCode: string;
  transactionStatus: string;
  amount: string;
  currency: 'VND';
  receivedAt: Date;
  verifiedAt: Date;
  outcome: GatewayOutcome;
}

// Evidence methods require a caller-owned transaction and already verified data.
// The caller locks booking, then payment, before invoking mutation methods.
@Injectable()
export class PaymentGatewayRepository {
  async insertOrGetEvent(client: PoolClient, event: VerifiedGatewayEvent) {
    const values = [event.paymentId, event.provider, event.environment, event.merchantId,
      event.source, event.merchantReference, event.gatewayTransactionNumber,
      event.responseCode, event.transactionStatus, event.amount, event.currency,
      event.receivedAt, event.verifiedAt, event.outcome];
    const inserted = await client.query(`INSERT INTO public.payment_gateway_events
      (payment_id,provider,environment,merchant_id,event_source,merchant_transaction_reference,
       gateway_transaction_number,response_code,transaction_status,amount,currency,received_at,verified_at,processing_outcome)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT ON CONSTRAINT uq_gateway_event_identity DO NOTHING RETURNING *`, values);
    if (inserted.rows[0]) return { event: inserted.rows[0], inserted: true };
    const existing = await client.query(`SELECT * FROM public.payment_gateway_events
      WHERE payment_id=$1 AND provider=$2 AND environment=$3 AND merchant_id=$4
      AND merchant_transaction_reference=$5 AND gateway_transaction_number=$6
      AND response_code=$7 AND transaction_status=$8 AND amount=$9 AND currency=$10`,
    [event.paymentId, event.provider, event.environment, event.merchantId, event.merchantReference,
      event.gatewayTransactionNumber, event.responseCode, event.transactionStatus, event.amount, event.currency]);
    if (!existing.rows[0]) throw new Error('Gateway event conflict is not visible; retry the transaction.');
    return { event: existing.rows[0], inserted: false };
  }

  async findEventsByPayment(client: PoolClient, paymentId: number) {
    return (await client.query('SELECT * FROM public.payment_gateway_events WHERE payment_id=$1 ORDER BY id', [paymentId])).rows;
  }

  async findEventsByGatewayTransaction(client: PoolClient, provider: 'VNPAY', environment: 'SANDBOX' | 'PRODUCTION', merchantId: string, transactionNumber: string) {
    return (await client.query(`SELECT * FROM public.payment_gateway_events
      WHERE provider=$1 AND environment=$2 AND merchant_id=$3 AND gateway_transaction_number=$4 ORDER BY id`,
    [provider, environment, merchantId, transactionNumber])).rows;
  }

  async findVerifiedSuccessesByBooking(client: PoolClient, bookingId: number) {
    return (await client.query(`SELECT e.* FROM public.payment_gateway_events e
      JOIN public.payments p ON p.id=e.payment_id WHERE p.booking_id=$1
      AND e.response_code='00' AND e.transaction_status='00' ORDER BY e.id`, [bookingId])).rows;
  }

  async updateOutcome(client: PoolClient, eventId: string, expected: GatewayOutcome, outcome: GatewayOutcome) {
    if (expected !== 'UNRESOLVED') throw new Error('Only unresolved gateway events may be processed.');
    return (await client.query(`UPDATE public.payment_gateway_events SET processing_outcome=$3
      WHERE id=$1 AND processing_outcome=$2 RETURNING *`, [eventId, expected, outcome])).rows[0] ?? null;
  }

  async insertOrGetException(client: PoolClient, paymentId: number, eventId: string, transactionNumber: string, type: ExceptionType) {
    const args = [paymentId, eventId, transactionNumber, type];
    const inserted = await client.query(`INSERT INTO public.payment_exceptions
      (payment_id,gateway_event_id,gateway_transaction_number,exception_type)
      VALUES ($1,$2,$3,$4) ON CONFLICT ON CONSTRAINT uq_payment_exception_incident DO NOTHING RETURNING *`, args);
    if (inserted.rows[0]) return { exception: inserted.rows[0], inserted: true };
    const existing = await client.query(`SELECT x.* FROM public.payment_exceptions x
      JOIN public.payment_gateway_events e ON e.id=$2 AND e.payment_id=$1 AND e.gateway_transaction_number=$3
      WHERE x.payment_id=$1 AND x.gateway_transaction_number=$3 AND x.exception_type=$4`, args);
    if (!existing.rows[0]) throw new Error('Exception conflict is not visible or event does not match; retry the transaction.');
    return { exception: existing.rows[0], inserted: false };
  }

  async findExceptionsByPayment(client: PoolClient, paymentId: number) {
    return (await client.query('SELECT * FROM public.payment_exceptions WHERE payment_id=$1 ORDER BY id', [paymentId])).rows;
  }

  async findExceptionsByBooking(client: PoolClient, bookingId: number) {
    return (await client.query(`SELECT x.* FROM public.payment_exceptions x JOIN public.payments p ON p.id=x.payment_id
      WHERE p.booking_id=$1 ORDER BY x.id`, [bookingId])).rows;
  }

  async findOpenExceptions(client: PoolClient, limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid limit.');
    return (await client.query("SELECT * FROM public.payment_exceptions WHERE resolution_status='OPEN' ORDER BY created_at,id LIMIT $1", [limit])).rows;
  }

  async setRequestMetadata(client: PoolClient, paymentId: number, createdAt: Date, expiresAt: Date, merchantId: string) {
    return (await client.query(`UPDATE public.payments SET gateway_request_created_at=$2,
      gateway_request_expires_at=$3, gateway_merchant_id=$4 WHERE id=$1 AND payment_method='VNPAY'
      AND ((gateway_request_created_at IS NULL AND gateway_request_expires_at IS NULL AND gateway_merchant_id IS NULL)
       OR (gateway_request_created_at=$2 AND gateway_request_expires_at=$3 AND gateway_merchant_id=$4)) RETURNING
      gateway_request_created_at, gateway_request_expires_at, gateway_merchant_id`,
    [paymentId, createdAt, expiresAt, merchantId])).rows[0] ?? null;
  }

  async getRequestMetadata(client: PoolClient, paymentId: number) {
    return (await client.query(`SELECT gateway_request_created_at, gateway_request_expires_at, gateway_merchant_id
      FROM public.payments WHERE id=$1 AND payment_method='VNPAY'`, [paymentId])).rows[0] ?? null;
  }

  // Use an autocommit connection; do not hold a transaction across network I/O.
  // Ownership is enforced here; the 90s lease exceeds the 60s maximum network timeout.
  async tryAcquireReconciliationClaim(client: PoolClient, paymentId: number, userId: number) {
    const token = randomUUID();
    const result = await client.query(`UPDATE public.payments p SET
      reconciliation_last_attempt_at=clock_timestamp(), reconciliation_claim_token=$3,
      reconciliation_claim_expires_at=clock_timestamp()+INTERVAL '90 seconds'
      WHERE p.id=$1 AND p.payment_method='VNPAY' AND p.status='PENDING'
      AND p.transaction_reference IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.bookings b WHERE b.id=p.booking_id AND b.user_id=$2)
      AND (p.reconciliation_claim_expires_at IS NULL OR p.reconciliation_claim_expires_at<=clock_timestamp())
      AND (p.reconciliation_last_attempt_at IS NULL OR p.reconciliation_last_attempt_at<=clock_timestamp()-INTERVAL '5 minutes')
      RETURNING reconciliation_claim_token,reconciliation_claim_expires_at,reconciliation_last_attempt_at`, [paymentId, userId, token]);
    if (result.rows[0]) return { acquired: true, ...result.rows[0] };
    const state = await this.getReconciliationState(client, paymentId, userId);
    return { acquired: false, state };
  }

  async releaseReconciliationClaim(client: PoolClient, paymentId: number, userId: number, token: string) {
    const result = await client.query(`UPDATE public.payments p SET reconciliation_claim_token=NULL,
      reconciliation_claim_expires_at=NULL, reconciliation_last_attempt_at=clock_timestamp() WHERE p.id=$1 AND p.reconciliation_claim_token=$3
      AND EXISTS (SELECT 1 FROM public.bookings b WHERE b.id=p.booking_id AND b.user_id=$2) RETURNING p.id`, [paymentId, userId, token]);
    return result.rowCount === 1;
  }

  async getReconciliationState(client: PoolClient, paymentId: number, userId: number) {
    return (await client.query(`SELECT p.status,p.payment_method,p.reconciliation_last_attempt_at,
      p.reconciliation_claim_expires_at,
      GREATEST(p.reconciliation_claim_expires_at,p.reconciliation_last_attempt_at+INTERVAL '5 minutes') AS retry_at
      FROM public.payments p JOIN public.bookings b ON b.id=p.booking_id
      WHERE p.id=$1 AND b.user_id=$2 AND p.payment_method='VNPAY'`, [paymentId, userId])).rows[0] ?? null;
  }
}
