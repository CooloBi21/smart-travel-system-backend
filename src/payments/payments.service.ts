import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { EmailNotificationsService } from '../email-notifications/email-notifications.service';
import {
  PaymentRecord,
  PaymentsRepository,
  PaymentStatus,
} from './repositories/payments.repository';
import { SimulatePaymentDto } from './dto/simulate-payment.dto';
import {
  buildVnpayPaymentUrl,
  formatVnpayDate,
  normalizeVnpayParameters,
  signVnpayRaw,
  verifyVnpaySignature,
  verifyVnpayRawSignature,
} from './vnpay';

interface BookingPaymentContext {
  id: number;
  userId: number;
  guestCount: number;
  unitPrice: number;
  departureDate: string;
  status: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED';
}

function assertDepartureIsUpcoming(departureDate: string | Date): void {
  const departureTime = new Date(departureDate).getTime();

  if (!Number.isFinite(departureTime) || departureTime <= Date.now()) {
    throw new BadRequestException(
      'Payment cannot be processed because the tour departure date has passed.',
    );
  }
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly reconciliationRequests = new Map<number, { inFlight: boolean; nextAllowed: number }>();
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly paymentsRepository: PaymentsRepository,
    private readonly configService?: ConfigService,
    private readonly emailNotificationsService?: EmailNotificationsService,
  ) {}

  private getVnpayConfig() {
    const get = (key: string) =>
      this.configService?.get<string>(key)?.trim() || '';
    const config = {
      tmnCode: get('VNPAY_TMN_CODE'),
      hashSecret: get('VNPAY_HASH_SECRET'),
      paymentUrl: get('VNPAY_PAYMENT_URL'),
      returnUrl: get('VNPAY_RETURN_URL'),
      apiVersion: '2.1.0',
      queryUrl:
        get('VNPAY_QUERY_URL') ||
        'https://sandbox.vnpayment.vn/merchant_webapi/api/transaction',
      frontendUrl: get('FRONTEND_URL') || 'http://localhost:5173',
    };

    const missing = Object.entries(config)
      .filter(([key, value]) => !['frontendUrl', 'queryUrl'].includes(key) && !value)
      .map(([key]) => key);

    if (missing.length > 0) {
      throw new ServiceUnavailableException(
        `VNPay Sandbox is not configured (${missing.join(', ')}).`,
      );
    }

    for (const [name, value] of [['VNPAY_PAYMENT_URL', config.paymentUrl], ['VNPAY_QUERY_URL', config.queryUrl]]) {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        throw new ServiceUnavailableException(`${name} must be a valid VNPay Sandbox URL.`);
      }
      if (url.protocol !== 'https:' || url.hostname !== 'sandbox.vnpayment.vn' || url.port || url.username || url.password) {
        throw new ServiceUnavailableException(`${name} must use the VNPay Sandbox host over HTTPS.`);
      }
    }

    return config;
  }

  private getVnpayTestConfig() {
    const get = (key: string) =>
      this.configService?.get<string>(key)?.trim() || '';
    if (get('VNPAY_TEST_ENABLED').toLowerCase() !== 'true' || get('VNPAY_TEST_ENVIRONMENT') !== 'TEST') {
      throw new ServiceUnavailableException('VNPay TEST is not explicitly enabled.');
    }
    const config = {
      tmnCode: get('VNPAY_TEST_TMN_CODE'),
      hashSecret: get('VNPAY_TEST_HASH_SECRET'),
      paymentUrl: get('VNPAY_TEST_PAYMENT_URL'),
      queryUrl: get('VNPAY_TEST_QUERY_URL'),
      returnUrl: get('VNPAY_TEST_RETURN_URL'),
      ipnUrl: get('VNPAY_TEST_IPN_URL'),
      apiVersion: get('VNPAY_TEST_API_VERSION'),
      expirationMinutes: get('VNPAY_TEST_EXPIRE_MINUTES'),
      frontendUrl: get('FRONTEND_URL') || 'http://localhost:5173',
    };
    const missing = Object.entries(config)
      .filter(([key, value]) => !['frontendUrl', 'queryUrl'].includes(key) && !value)
      .map(([key]) => key);
    if (missing.length) {
      throw new ServiceUnavailableException(`VNPay TEST is not configured (${missing.join(', ')}).`);
    }
    if (!/^\d+(?:\.\d+){1,2}$/.test(config.apiVersion)) {
      throw new ServiceUnavailableException('VNPAY_TEST_API_VERSION must match the version supplied by the TEST merchant.');
    }
    const expirationMinutes = Number(config.expirationMinutes);
    if (!Number.isInteger(expirationMinutes) || expirationMinutes < 1 || expirationMinutes > 120) {
      throw new ServiceUnavailableException('VNPAY_TEST_EXPIRE_MINUTES must be an integer from 1 to 120 per the TEST merchant specification.');
    }
    let returnUrl: URL | null = null;
    let ipnUrl: URL | null = null;
    for (const [name, value] of [
      ['VNPAY_TEST_PAYMENT_URL', config.paymentUrl],
      ...(config.queryUrl ? [['VNPAY_TEST_QUERY_URL', config.queryUrl]] : []),
      ['VNPAY_TEST_RETURN_URL', config.returnUrl],
      ['VNPAY_TEST_IPN_URL', config.ipnUrl],
    ]) {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        throw new ServiceUnavailableException(`${name} must be a valid HTTPS URL from the TEST merchant specification.`);
      }
      if (url.protocol !== 'https:' || url.port || url.username || url.password) {
        throw new ServiceUnavailableException(`${name} must use HTTPS without credentials or a custom port.`);
      }
      if (name === 'VNPAY_TEST_RETURN_URL') returnUrl = url;
      if (name === 'VNPAY_TEST_IPN_URL') ipnUrl = url;
      if (name === 'VNPAY_TEST_PAYMENT_URL' &&
          (url.hostname !== 'sandbox.vnpaytest.vn' || url.pathname !== '/paymentv2/vpcpay.html')) {
        throw new ServiceUnavailableException('VNPAY_TEST_PAYMENT_URL must use the approved TEST merchant payment endpoint.');
      }
      if (name === 'VNPAY_TEST_QUERY_URL' && url.hostname !== 'sandbox.vnpaytest.vn') {
        throw new ServiceUnavailableException('VNPAY_TEST_QUERY_URL must use the approved TEST merchant host.');
      }
    }
    if (
      !returnUrl || !ipnUrl ||
      returnUrl.origin !== ipnUrl.origin ||
      returnUrl.pathname !== '/api/payments/vnpay/return' ||
      ipnUrl.pathname !== '/api/payments/vnpay/ipn' ||
      returnUrl.search || returnUrl.hash || ipnUrl.search || ipnUrl.hash
    ) {
      throw new ServiceUnavailableException('VNPay TEST Return/IPN URLs must target the matching public API callbacks on one Backend origin.');
    }
    return config;
  }

  private getConfigForTransactionReference(reference: string) {
    return reference.startsWith('VNPT')
      ? this.getVnpayTestConfig()
      : this.getVnpayConfig();
  }

  private assertSimulationEnabled(): void {
    if (this.configService?.get<string>('PAYMENT_SIMULATION_ENABLED')?.trim().toLowerCase() !== 'true') {
      throw new ForbiddenException('Simulated payments are disabled.');
    }
  }

  async createVnpayPayment(
    userId: number,
    bookingId: number,
    clientIp: string,
  ): Promise<{
    payment: PaymentRecord;
    paymentUrl: string;
  }> {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException('Invalid authenticated user.');
    }

    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException('Invalid booking ID.');
    }

    const config = this.getVnpayTestConfig();
    const result = await this.databaseService.withTransaction(
      async (client) => {
        const bookingResult = await client.query<BookingPaymentContext>(
          `
            SELECT
              b.id,
              b.user_id AS "userId",
              b.guest_count AS "guestCount",
              b.unit_price AS "unitPrice",
              b.status,
              td.departure_date AS "departureDate"
            FROM public.bookings b
            INNER JOIN public.tour_departures td
              ON td.id = b.tour_departure_id
            WHERE b.id = $1
            FOR UPDATE OF b
          `,
          [bookingId],
        );
        const booking = bookingResult.rows[0];

        if (!booking || booking.userId !== userId) {
          throw new NotFoundException('Booking not found.');
        }
        if (booking.status !== 'PENDING') {
          throw new BadRequestException(
            `Booking cannot be paid because its current status is "${booking.status}".`,
          );
        }

        assertDepartureIsUpcoming(booking.departureDate);

        const successfulPayment = await client.query(
          `SELECT id FROM public.payments WHERE booking_id = $1 AND status = 'SUCCESS' LIMIT 1`,
          [bookingId],
        );
        if (successfulPayment.rows[0]) {
          throw new BadRequestException(
            'This booking has already been paid successfully.',
          );
        }


        const pendingVnpay = await client.query(
          `SELECT id FROM public.payments
           WHERE booking_id = $1 AND status = 'PENDING'
           ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE`,
          [bookingId],
        );
        if (pendingVnpay.rows[0]) {
          throw new ConflictException(
            `Payment #${pendingVnpay.rows[0].id} is still pending. Resolve it before creating another payment.`,
          );
        }

        const amount =
          Number(booking.guestCount) * Number(booking.unitPrice);
        if (!Number.isSafeInteger(amount) || amount <= 0) {
          throw new BadRequestException(
            'Unable to calculate the booking payment amount.',
          );
        }

        const transactionReference =
          `VNPT${Date.now()}${randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const paymentResult = await client.query<PaymentRecord>(
          `
            INSERT INTO public.payments (
              booking_id, amount, currency, payment_method,
              status, transaction_reference
            )
            VALUES ($1, $2, 'VND', 'VNPAY', 'PENDING', $3)
            RETURNING
              id,
              booking_id AS "bookingId",
              amount,
              currency,
              payment_method AS "paymentMethod",
              status,
              transaction_reference AS "transactionReference",
              paid_at AS "paidAt",
              failure_reason AS "failureReason",
              created_at AS "createdAt",
              updated_at AS "updatedAt"
          `,
          [bookingId, amount, transactionReference],
        );

        return { payment: paymentResult.rows[0], amount };
      },
    );

    const now = new Date();
    const expiresAt = new Date(now.getTime() + Number(config.expirationMinutes) * 60 * 1000);
    const parameters = {
      vnp_Version: config.apiVersion,
      vnp_Command: 'pay',
      vnp_TmnCode: config.tmnCode,
      vnp_Amount: String(result.amount * 100),
      vnp_CurrCode: 'VND',
      vnp_TxnRef: result.payment.transactionReference as string,
      vnp_OrderInfo: `Thanh toan booking ${bookingId}`,
      vnp_OrderType: 'other',
      vnp_Locale: 'vn',
      vnp_ReturnUrl: config.returnUrl,
      vnp_IpAddr: clientIp.replace(/^::ffff:/, '').slice(0, 45),
      vnp_CreateDate: formatVnpayDate(now),
      vnp_ExpireDate: formatVnpayDate(expiresAt),
    };

    return {
      payment: result.payment,
      paymentUrl: buildVnpayPaymentUrl(
        config.paymentUrl,
        parameters,
        config.hashSecret,
      ),
    };
  }

  async handleVnpayIpn(query: Record<string, string>): Promise<{
    RspCode: string;
    Message: string;
  }> {
    const reference = query.vnp_TxnRef || 'missing';
    this.logger.log(`VNPay IPN received txnRef=${reference}`);
    let config: ReturnType<PaymentsService['getVnpayConfig']> | ReturnType<PaymentsService['getVnpayTestConfig']>;
    try {
      config = this.getConfigForTransactionReference(reference);
    } catch {
      this.logger.error(`VNPay IPN rejected txnRef=${reference} reason=config`);
      return { RspCode: '99', Message: 'Merchant configuration unavailable' };
    }

    if (!verifyVnpaySignature(query, config.hashSecret)) {
      this.logger.warn(`VNPay IPN rejected txnRef=${reference} reason=signature`);
      return { RspCode: '97', Message: 'Invalid signature' };
    }
    if (query.vnp_TmnCode !== config.tmnCode) {
      this.logger.warn(`VNPay IPN rejected txnRef=${reference} reason=merchant`);
      return { RspCode: '97', Message: 'Invalid merchant code' };
    }

    const transactionReference = query.vnp_TxnRef;
    const receivedAmount = Number(query.vnp_Amount);
    if (!transactionReference || !Number.isSafeInteger(receivedAmount)) {
      return { RspCode: '01', Message: 'Order not found' };
    }

    const result = await this.databaseService.withTransaction(async (client) => {
      const bookingResult = await client.query<BookingPaymentContext & {
        paymentId: number;
      }>(
        `
          SELECT
            b.id,
            b.user_id AS "userId",
            b.guest_count AS "guestCount",
            b.unit_price AS "unitPrice",
            b.status,
            td.departure_date AS "departureDate",
            p.id AS "paymentId"
          FROM public.payments p
          INNER JOIN public.bookings b ON b.id = p.booking_id
          INNER JOIN public.tour_departures td ON td.id = b.tour_departure_id
          WHERE p.transaction_reference = $1
            AND p.payment_method = 'VNPAY'
          FOR UPDATE OF b
        `,
        [transactionReference],
      );
      const booking = bookingResult.rows[0];
      if (!booking) {
        return { RspCode: '01', Message: 'Order not found' };
      }

      const paymentResult = await client.query<PaymentRecord>(
        `
          SELECT
            id,
            booking_id AS "bookingId",
            amount,
            currency,
            payment_method AS "paymentMethod",
            status,
            transaction_reference AS "transactionReference",
            paid_at AS "paidAt",
            failure_reason AS "failureReason",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM public.payments
          WHERE id = $1 AND payment_method = 'VNPAY'
          FOR UPDATE
        `,
        [booking.paymentId],
      );
      const payment = paymentResult.rows[0];
      if (!payment) {
        return { RspCode: '01', Message: 'Order not found' };
      }
      if (Number(payment.amount) * 100 !== receivedAmount) {
        return { RspCode: '04', Message: 'Invalid amount' };
      }
      if (payment.status === 'SUCCESS') {
        return { RspCode: '02', Message: 'Order already confirmed' };
      }
      if (payment.status !== 'PENDING') {
        return { RspCode: '02', Message: 'Order already processed' };
      }

      const succeeded =
        query.vnp_ResponseCode === '00' &&
        query.vnp_TransactionStatus === '00';

      if (!succeeded) {
        // Only the documented error status can be handled as a failed attempt.
        // Pending, reversed and suspicious transactions require reconciliation.
        const finalFailureCodes = new Set(['09', '10', '11', '12', '13', '24', '51', '65', '79']);
        if (query.vnp_TransactionStatus !== '02' || !finalFailureCodes.has(query.vnp_ResponseCode)) {
          this.logger.warn(`VNPay IPN unresolved txnRef=${reference} status=${query.vnp_TransactionStatus || 'missing'}`);
          return { RspCode: '99', Message: 'Transaction requires verification' };
        }
        await client.query(
          `
            UPDATE public.payments
            SET status = 'FAILED', paid_at = NULL,
                failure_reason = $2, updated_at = NOW()
            WHERE id = $1 AND status = 'PENDING' AND payment_method = 'VNPAY'
          `,
          [
            payment.id,
            `VNPay response ${query.vnp_ResponseCode || 'unknown'} / ${query.vnp_TransactionStatus || 'unknown'}`,
          ],
        );
        return { RspCode: '00', Message: 'Confirm Success' };
      }

      if (booking.status !== 'PENDING') {
        return { RspCode: '02', Message: 'Booking is not payable' };
      }

      const paymentUpdate = await client.query(
        `
          UPDATE public.payments
          SET status = 'SUCCESS', paid_at = NOW(),
              failure_reason = NULL, updated_at = NOW()
          WHERE id = $1 AND status = 'PENDING' AND payment_method = 'VNPAY'
          RETURNING id
        `,
        [payment.id],
      );
      if (!paymentUpdate.rows[0]) {
        return { RspCode: '02', Message: 'Order already processed' };
      }

      const bookingUpdate = await client.query(
        `
          UPDATE public.bookings
          SET status = 'CONFIRMED', confirmed_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND status = 'PENDING'
          RETURNING id
        `,
        [booking.id],
      );
      if (!bookingUpdate.rows[0]) {
        throw new BadRequestException(
          'VNPay succeeded but the booking could not be confirmed.',
        );
      }

      await this.emailNotificationsService?.enqueueBookingConfirmation(client, booking.id);

      return { RspCode: '00', Message: 'Confirm Success' };
    });
    this.logger.log(
      `VNPay IPN processed txnRef=${reference} rspCode=${result.RspCode}`,
    );
    return result;
  }

  async reconcileVnpayPayment(
    userId: number,
    paymentId: number,
    clientIp: string,
  ): Promise<{ payment: PaymentRecord; bookingStatus: string; gatewayStatus: string }> {
    const context = await this.databaseService.query<PaymentRecord & {
      userId: number;
      bookingStatus: string;
    }>(
      `SELECT p.id, p.booking_id AS "bookingId", p.amount, p.currency,
              p.payment_method AS "paymentMethod", p.status,
              p.transaction_reference AS "transactionReference", p.paid_at AS "paidAt",
              p.failure_reason AS "failureReason", p.created_at AS "createdAt",
              p.updated_at AS "updatedAt", b.user_id AS "userId",
              b.status AS "bookingStatus"
       FROM public.payments p INNER JOIN public.bookings b ON b.id = p.booking_id
       WHERE p.id = $1`,
      [paymentId],
    );
    const payment = context.rows[0];
    if (!payment || payment.userId !== userId || payment.paymentMethod !== 'VNPAY') {
      throw new NotFoundException('Payment not found.');
    }
    if (payment.status === 'SUCCESS') {
      return { payment, bookingStatus: payment.bookingStatus, gatewayStatus: '00' };
    }
    if (payment.status !== 'PENDING' || !payment.transactionReference) {
      throw new ConflictException('Only a pending VNPay payment can be reconciled.');
    }

    const config = this.getConfigForTransactionReference(payment.transactionReference);
    if (!config.queryUrl) {
      throw new ServiceUnavailableException(
        'QueryDR is not configured for this merchant; payment confirmation must arrive through the signed IPN.',
      );
    }
    const nowMs = Date.now();
    for (const [id, request] of this.reconciliationRequests) {
      if (!request.inFlight && request.nextAllowed <= nowMs) this.reconciliationRequests.delete(id);
    }
    const previous = this.reconciliationRequests.get(paymentId);
    if (previous && (previous.inFlight || previous.nextAllowed > nowMs)) {
      throw new HttpException('Đang đối soát hoặc vừa đối soát. Vui lòng thử lại sau 5 phút.', 429);
    }
    const requestState = { inFlight: true, nextAllowed: nowMs + 5 * 60 * 1000 };
    this.reconciliationRequests.set(paymentId, requestState);
    try {
    const now = new Date();
    const timestamp = /^(?:VNP|VNPT)(\d{13})/.exec(payment.transactionReference)?.[1];
    const transactionDate = formatVnpayDate(
      timestamp ? new Date(Number(timestamp)) : new Date(payment.createdAt),
    );
    const body: Record<string, string> = {
      vnp_RequestId: randomUUID().replace(/-/g, '').slice(0, 32),
      vnp_Version: config.apiVersion || '2.1.0',
      vnp_Command: 'querydr',
      vnp_TmnCode: config.tmnCode,
      vnp_TxnRef: payment.transactionReference,
      vnp_TransactionDate: transactionDate,
      vnp_CreateDate: formatVnpayDate(now),
      vnp_IpAddr: clientIp.replace(/^::ffff:/, '').slice(0, 45),
      vnp_OrderInfo: `Doi soat payment ${payment.id}`,
    };
    const requestData = [
      'vnp_RequestId', 'vnp_Version', 'vnp_Command', 'vnp_TmnCode',
      'vnp_TxnRef', 'vnp_TransactionDate', 'vnp_CreateDate', 'vnp_IpAddr',
      'vnp_OrderInfo',
    ].map((key) => body[key]).join('|');
    body.vnp_SecureHash = signVnpayRaw(requestData, config.hashSecret);

    this.logger.log(`VNPay QueryDR sent paymentId=${payment.id} txnRef=${payment.transactionReference}`);
    let response: Record<string, unknown>;
    const configuredTimeout = Number(this.configService?.get<string>('VNPAY_QUERY_TIMEOUT_MS') || 15000);
    const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout >= 100 && configuredTimeout <= 60000 ? configuredTimeout : 15000;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const gatewayResponse = await fetch(config.queryUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!gatewayResponse.ok) throw new Error(`HTTP ${gatewayResponse.status}`);
      const result: unknown = await gatewayResponse.json();
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid response');
      response = result as Record<string, unknown>;
    } catch (error) {
      this.logger.error(`VNPay QueryDR failed paymentId=${payment.id} reason=${controller.signal.aborted ? 'timeout' : 'gateway'}`);
      throw new ServiceUnavailableException('Unable to query VNPay at this time.', { cause: error });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.vnp_ResponseId || !response.vnp_ResponseCode || !response.vnp_SecureHash) {
      const missingFields = ['vnp_ResponseId', 'vnp_ResponseCode', 'vnp_SecureHash']
        .filter((key) => !response[key]);
      const code = String(response.vnp_ResponseCode ?? '');
      this.logger.warn(
        `VNPay QueryDR incomplete paymentId=${payment.id} responseCode=${/^\d{2}$/.test(code) ? code : 'unavailable'} missing=${missingFields.join(',')}`,
      );
      throw new ServiceUnavailableException('VNPay returned an incomplete QueryDR response.');
    }

    const responseData = [
      'vnp_ResponseId', 'vnp_Command', 'vnp_ResponseCode', 'vnp_Message',
      'vnp_TmnCode', 'vnp_TxnRef', 'vnp_Amount', 'vnp_BankCode', 'vnp_PayDate',
      'vnp_TransactionNo', 'vnp_TransactionType', 'vnp_TransactionStatus',
      'vnp_OrderInfo', 'vnp_PromotionCode', 'vnp_PromotionAmount',
    ].map((key) => String(response[key] ?? '')).join('|');
    if (!verifyVnpayRawSignature(responseData, response.vnp_SecureHash, config.hashSecret)) {
      this.logger.warn(`VNPay QueryDR rejected paymentId=${payment.id} reason=signature`);
      throw new ServiceUnavailableException('VNPay returned an invalid QueryDR signature.');
    }
    const responseCode = String(response.vnp_ResponseCode ?? '');
    if (responseCode !== '00') {
      this.logger.warn(`VNPay QueryDR unresolved paymentId=${payment.id} responseCode=${responseCode}`);
      throw new ConflictException(`VNPay could not verify this transaction (code ${responseCode}).`);
    }
    if (
      response.vnp_TmnCode !== config.tmnCode ||
      response.vnp_TxnRef !== payment.transactionReference ||
      Number(response.vnp_Amount) !== Number(payment.amount) * 100 ||
      !response.vnp_TransactionStatus
    ) {
      this.logger.warn(`VNPay QueryDR rejected paymentId=${payment.id} reason=data-mismatch`);
      throw new ConflictException('VNPay reconciliation data does not match this payment.');
    }
    const gatewayStatus = String(response.vnp_TransactionStatus ?? '');
    if (gatewayStatus !== '00') {
      this.logger.log(`VNPay QueryDR pending/non-success paymentId=${payment.id} status=${gatewayStatus}`);
      return { payment, bookingStatus: payment.bookingStatus, gatewayStatus };
    }

    const settled = await this.databaseService.withTransaction(async (client) => {
      const locked = await client.query<{ bookingId: number; userId: number; bookingStatus: string }>(
        `SELECT b.id AS "bookingId", b.user_id AS "userId", b.status AS "bookingStatus"
         FROM public.bookings b INNER JOIN public.payments p ON p.booking_id = b.id
         WHERE p.id = $1 AND p.payment_method = 'VNPAY' FOR UPDATE OF b`,
        [paymentId],
      );
      const booking = locked.rows[0];
      if (!booking || booking.userId !== userId) throw new NotFoundException('Payment not found.');
      const lockedPayment = await client.query<PaymentRecord>(
        `SELECT id, booking_id AS "bookingId", amount, currency,
                payment_method AS "paymentMethod", status,
                transaction_reference AS "transactionReference", paid_at AS "paidAt",
                failure_reason AS "failureReason", created_at AS "createdAt", updated_at AS "updatedAt"
         FROM public.payments WHERE id = $1 AND payment_method = 'VNPAY' FOR UPDATE`,
        [paymentId],
      );
      const current = lockedPayment.rows[0];
      if (!current) throw new NotFoundException('Payment not found.');
      if (current.status === 'SUCCESS' && booking.bookingStatus === 'CONFIRMED') return current;
      if (current.transactionReference !== payment.transactionReference || Number(current.amount) !== Number(payment.amount)) {
        throw new ConflictException('Payment changed while reconciliation was running.');
      }
      if (current.status !== 'PENDING' || booking.bookingStatus !== 'PENDING') {
        throw new ConflictException('Payment or booking was processed while reconciliation was running.');
      }
      const updated = await client.query<PaymentRecord>(
        `UPDATE public.payments SET status='SUCCESS', paid_at=NOW(), failure_reason=NULL, updated_at=NOW()
         WHERE id=$1 AND status='PENDING' AND payment_method='VNPAY' RETURNING id, booking_id AS "bookingId", amount, currency,
         payment_method AS "paymentMethod", status, transaction_reference AS "transactionReference",
         paid_at AS "paidAt", failure_reason AS "failureReason", created_at AS "createdAt", updated_at AS "updatedAt"`,
        [paymentId],
      );
      const bookingUpdate = await client.query(
        `UPDATE public.bookings SET status='CONFIRMED', confirmed_at=NOW(), updated_at=NOW()
         WHERE id=$1 AND status='PENDING' RETURNING id`,
        [booking.bookingId],
      );
      if (!updated.rows[0] || !bookingUpdate.rows[0]) throw new ConflictException('Reconciliation lost a concurrent update.');
      await this.emailNotificationsService?.enqueueBookingConfirmation(client, booking.bookingId);
      return updated.rows[0];
    });
    this.logger.log(`VNPay QueryDR confirmed paymentId=${payment.id} txnRef=${payment.transactionReference}`);
    return { payment: settled, bookingStatus: 'CONFIRMED', gatewayStatus };
    } finally {
      requestState.inFlight = false;
      requestState.nextAllowed = Date.now() + 5 * 60 * 1000;
    }
  }

  async getVnpayReturnRedirect(
    query: Record<string, string>,
  ): Promise<string> {
    const config = this.getConfigForTransactionReference(query.vnp_TxnRef || '');
    const frontendUrl = config.frontendUrl.replace(/\/$/, '');

    if (
      !verifyVnpaySignature(query, config.hashSecret) ||
      query.vnp_TmnCode !== config.tmnCode
    ) {
      return `${frontendUrl}/my-bookings?vnpay=invalid`;
    }

    const payment = await this.paymentsRepository.findByTransactionReference(
      query.vnp_TxnRef || '',
    );
    if (!payment || payment.paymentMethod !== 'VNPAY') {
      return `${frontendUrl}/my-bookings?vnpay=unknown`;
    }

    if (Number(payment.amount) * 100 !== Number(query.vnp_Amount)) {
      return `${frontendUrl}/payment/${payment.bookingId}?vnpay=invalid`;
    }

    const gatewayResult =
      query.vnp_ResponseCode === '00' &&
      query.vnp_TransactionStatus === '00'
        ? 'pending-confirmation'
        : 'failed';
    return `${frontendUrl}/payment/${payment.bookingId}?vnpay=${gatewayResult}`;
  }

  async createPayment(
    userId: number,
    bookingId: number,
  ): Promise<{
    payment: PaymentRecord;
    totalAmount: number;
  }> {
    this.assertSimulationEnabled();
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException('Invalid authenticated user.');
    }

    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException('Invalid booking ID.');
    }

    return this.databaseService.withTransaction(async (client) => {
      const bookingResult = await client.query<BookingPaymentContext>(
        `
          SELECT
            b.id,
            b.user_id AS "userId",
            b.guest_count AS "guestCount",
            b.unit_price AS "unitPrice",
            b.status,
            td.departure_date AS "departureDate"
          FROM public.bookings b
          INNER JOIN public.tour_departures td
            ON td.id = b.tour_departure_id
          WHERE b.id = $1
          FOR UPDATE OF b
        `,
        [bookingId],
      );

      const booking = bookingResult.rows[0];

      if (!booking) {
        throw new NotFoundException('Booking not found.');
      }

      if (booking.userId !== userId) {
        throw new NotFoundException(
          'Booking not found.',
        );
      }

      if (booking.status === 'PENDING') {
        assertDepartureIsUpcoming(booking.departureDate);
      }

      const successfulPaymentResult = await client.query(
        `
          SELECT
            id,
            booking_id AS "bookingId",
            amount,
            currency,
            payment_method AS "paymentMethod",
            status,
            transaction_reference AS "transactionReference",
            paid_at AS "paidAt",
            failure_reason AS "failureReason",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM public.payments
          WHERE booking_id = $1
            AND status = 'SUCCESS'
          ORDER BY paid_at DESC NULLS LAST, id DESC
          LIMIT 1
        `,
        [bookingId],
      );

      const totalAmount = Number(booking.guestCount) * Number(booking.unitPrice);
      const successfulPayment = successfulPaymentResult.rows[0] as PaymentRecord | undefined;
      if (successfulPayment && ['CONFIRMED', 'COMPLETED'].includes(booking.status)) {
        return { payment: successfulPayment, totalAmount };
      }
      if (successfulPayment) {
        throw new BadRequestException(
          'Successful payment exists but the booking state is inconsistent.',
        );
      }

      if (booking.status !== 'PENDING') {
        throw new BadRequestException(
          `Booking cannot be paid because its current status is "${booking.status}".`,
        );
      }

      const competingPayment = await client.query(
        `SELECT id FROM public.payments WHERE booking_id = $1 AND status = 'PENDING' ORDER BY id FOR UPDATE`,
        [bookingId],
      );
      if (competingPayment.rows.length > 0) {
        throw new ConflictException('A payment attempt is still pending. Resolve it before creating another payment.');
      }

      if (!Number.isFinite(totalAmount) || totalAmount < 0) {
        throw new BadRequestException(
          'Unable to calculate the booking payment amount.',
        );
      }

      const paymentResult = await client.query(
        `
          INSERT INTO public.payments (
            booking_id,
            amount,
            currency,
            payment_method,
            status
          )
          VALUES ($1, $2, 'VND', 'SIMULATED', 'PENDING')
          RETURNING
            id,
            booking_id AS "bookingId",
            amount,
            currency,
            payment_method AS "paymentMethod",
            status,
            transaction_reference AS "transactionReference",
            paid_at AS "paidAt",
            failure_reason AS "failureReason",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
        `,
        [bookingId, totalAmount],
      );

      const payment = paymentResult.rows[0] as PaymentRecord;

      return {
        payment,
        totalAmount,
      };
    });
  }

  async simulatePayment(
    userId: number,
    paymentId: number,
    dto: SimulatePaymentDto,
  ): Promise<PaymentRecord> {
    this.assertSimulationEnabled();
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException('Invalid authenticated user.');
    }

    if (!Number.isInteger(paymentId) || paymentId <= 0) {
      throw new BadRequestException('Invalid payment ID.');
    }

    const payment = await this.databaseService.withTransaction(async (client) => {
      const bookingResult = await client.query<BookingPaymentContext>(
        `
          SELECT
            b.id,
            b.user_id AS "userId",
            b.guest_count AS "guestCount",
            b.unit_price AS "unitPrice",
            b.status,
            td.departure_date AS "departureDate"
          FROM public.bookings b
          INNER JOIN public.payments p
            ON p.booking_id = b.id
          INNER JOIN public.tour_departures td
            ON td.id = b.tour_departure_id
          WHERE p.id = $1
          FOR UPDATE OF b
        `,
        [paymentId],
      );

      const booking = bookingResult.rows[0];

      if (!booking) {
        throw new NotFoundException('Payment not found.');
      }

      if (booking.userId !== userId) {
        throw new NotFoundException(
          'Payment not found.',
        );
      }

      if (booking.status === 'PENDING') {
        assertDepartureIsUpcoming(booking.departureDate);
      }

      const paymentResult = await client.query<PaymentRecord>(
        `
          SELECT
            id,
            booking_id AS "bookingId",
            amount,
            currency,
            payment_method AS "paymentMethod",
            status,
            transaction_reference AS "transactionReference",
            paid_at AS "paidAt",
            failure_reason AS "failureReason",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM public.payments
          WHERE id = $1
          FOR UPDATE
        `,
        [paymentId],
      );

      const payment = paymentResult.rows[0];

      if (!payment) {
        throw new NotFoundException('Payment not found.');
      }

      if (payment.paymentMethod !== 'SIMULATED') {
        throw new ConflictException('Only simulated payments can be processed by simulation.');
      }

      if (
        dto.result === 'SUCCESS' &&
        payment.status === 'SUCCESS' &&
        ['CONFIRMED', 'COMPLETED'].includes(booking.status)
      ) {
        return payment;
      }

      if (booking.status !== 'PENDING') {
        throw new BadRequestException(
          `Booking cannot be paid because its current status is "${booking.status}".`,
        );
      }

      if (payment.status !== 'PENDING') {
        throw new BadRequestException(
          `Payment cannot be processed because its current status is "${payment.status}".`,
        );
      }

      const pendingVnpay = await client.query(
        `SELECT id FROM public.payments WHERE booking_id = $1 AND payment_method = 'VNPAY' AND status = 'PENDING' ORDER BY id FOR UPDATE`,
        [payment.bookingId],
      );
      if (pendingVnpay.rows.length > 0) {
        throw new ConflictException('A VNPay payment is awaiting verification.');
      }



      if (dto.result === 'SUCCESS') {
        const transactionReference = this.generateTransactionReference();

        const updatedPaymentResult = await client.query(
          `
            UPDATE public.payments
            SET
              status = 'SUCCESS',
              transaction_reference = $2,
              paid_at = NOW(),
              failure_reason = NULL
            WHERE id = $1 AND status = 'PENDING' AND payment_method = 'SIMULATED'
            RETURNING
              id,
              booking_id AS "bookingId",
              amount,
              currency,
              payment_method AS "paymentMethod",
              status,
              transaction_reference AS "transactionReference",
              paid_at AS "paidAt",
              failure_reason AS "failureReason",
              created_at AS "createdAt",
              updated_at AS "updatedAt"
          `,
          [paymentId, transactionReference],
        );

        const updatedPayment =
          updatedPaymentResult.rows[0] as PaymentRecord;

        if (!updatedPayment) throw new ConflictException('Payment changed before simulation could be applied.');

        const bookingUpdateResult = await client.query<{ id: number }>(
          `
            UPDATE public.bookings
            SET
              status = 'CONFIRMED',
              confirmed_at = NOW()
            WHERE id = $1
              AND status = 'PENDING'
            RETURNING id
          `,
          [payment.bookingId],
        );

        if (!bookingUpdateResult.rows[0]) {
          throw new BadRequestException(
            'Payment succeeded but the booking could not be confirmed.',
          );
        }

        await this.emailNotificationsService?.enqueueBookingConfirmation(client, payment.bookingId);

        return updatedPayment;
      }

      const failureReason =
        dto.failureReason?.trim() || 'Simulated payment failed.';

      const updatedPaymentResult = await client.query(
        `
          UPDATE public.payments
          SET
            status = 'FAILED',
            failure_reason = $2,
            paid_at = NULL,
            transaction_reference = NULL
          WHERE id = $1 AND status = 'PENDING' AND payment_method = 'SIMULATED'
          RETURNING
            id,
            booking_id AS "bookingId",
            amount,
            currency,
            payment_method AS "paymentMethod",
            status,
            transaction_reference AS "transactionReference",
            paid_at AS "paidAt",
            failure_reason AS "failureReason",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
        `,
        [paymentId, failureReason],
      );

      if (!updatedPaymentResult.rows[0]) throw new ConflictException('Payment changed before simulation could be applied.');
      return updatedPaymentResult.rows[0] as PaymentRecord;
    });
    return payment;
  }

  private generateTransactionReference(): string {
    const timestamp = Date.now();
    const randomPart = Math.random()
      .toString(36)
      .slice(2, 10)
      .toUpperCase();

    return `SIM-${timestamp}-${randomPart}`;
  }
}
