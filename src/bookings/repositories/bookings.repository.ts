import { ConflictException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';

export type BookingStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'COMPLETED';

export type HistoricalDataSource =
  | 'SNAPSHOT_V1'
  | 'LEGACY_LIVE';

export interface BookingRecord {
  id: number;
  userId: number;
  tourDepartureId: number;
  guestCount: number;
  unitPrice: number;
  contactName: string;
  contactEmail: string;
  contactPhone: string | null;
  specialRequest: string | null;
  status: BookingStatus;
  createdAt: Date;
  updatedAt: Date;
  tourTitle?: string;
  companyName?: string;
  departureDate?: string;
  durationDays?: number;
  currency?: string;
  historicalDataSource?: HistoricalDataSource;
  paymentStatus?: string | null;
  paymentId?: number | null;
  paymentAmount?: number | null;
  paymentMethod?: string | null;
  paymentPaidAt?: Date | null;
}

export interface CompanyBookingRecord extends BookingRecord {
  tourId: number;
  tourTitle: string;
  durationDays: number;
  departureDate: string;
  tourEndDate: string;
  canComplete: boolean;
  departurePrice: number;
  departureCapacity: number;
  departureStatus:
    | 'SCHEDULED'
    | 'CLOSED'
    | 'CANCELLED'
    | 'COMPLETED';
  paymentId: number | null;
  paymentStatus: string | null;
  paymentAmount: number | null;
  paymentMethod: string | null;
  paymentPaidAt: Date | null;
}

@Injectable()
export class BookingsRepository {
  constructor(
    private readonly databaseService: DatabaseService,
  ) {}

  async findById(
    id: number,
  ): Promise<BookingRecord | null> {
    const result =
      await this.databaseService.query<BookingRecord>(
        `
          SELECT
            b.id,
            b.user_id AS "userId",
            b.tour_departure_id AS "tourDepartureId",
            b.guest_count AS "guestCount",
            b.unit_price AS "unitPrice",
            b.contact_name AS "contactName",
            b.contact_email AS "contactEmail",
            b.contact_phone AS "contactPhone",
            b.special_request AS "specialRequest",
            b.status,
            b.created_at AS "createdAt",
            b.updated_at AS "updatedAt",
            COALESCE(b.tour_title_snapshot, t.title) AS "tourTitle",
            COALESCE(b.company_name_snapshot, c.name) AS "companyName",
            COALESCE(b.departure_date_snapshot, td.departure_date) AS "departureDate",
            COALESCE(b.duration_days_snapshot, t.duration_days) AS "durationDays",
            COALESCE(b.currency_snapshot, 'VND') AS currency,
            CASE
              WHEN b.snapshot_version = 1 THEN 'SNAPSHOT_V1'
              ELSE 'LEGACY_LIVE'
            END AS "historicalDataSource"
          FROM public.bookings b
          LEFT JOIN public.tour_departures td
            ON td.id = b.tour_departure_id
          LEFT JOIN public.tours t
            ON t.id = td.tour_id
          LEFT JOIN public.companies c
            ON c.id = t.company_id
          WHERE b.id = $1
        `,
        [id],
      );

    return result.rows[0] ?? null;
  }

  async findByUserId(
    userId: number,
  ): Promise<BookingRecord[]> {
    const result =
      await this.databaseService.query<BookingRecord>(
        `
          SELECT
            b.id,
            b.user_id AS "userId",
            b.tour_departure_id AS "tourDepartureId",
            b.guest_count AS "guestCount",
            b.unit_price AS "unitPrice",
            b.contact_name AS "contactName",
            b.contact_email AS "contactEmail",
            b.contact_phone AS "contactPhone",
            b.special_request AS "specialRequest",
            b.status,
            b.created_at AS "createdAt",
            b.updated_at AS "updatedAt",
            COALESCE(b.tour_title_snapshot, t.title) AS "tourTitle",
            COALESCE(b.company_name_snapshot, c.name) AS "companyName",
            COALESCE(b.departure_date_snapshot, td.departure_date) AS "departureDate",
            COALESCE(b.duration_days_snapshot, t.duration_days) AS "durationDays",
            COALESCE(b.currency_snapshot, 'VND') AS currency,
            CASE
              WHEN b.snapshot_version = 1 THEN 'SNAPSHOT_V1'
              ELSE 'LEGACY_LIVE'
            END AS "historicalDataSource",
            selected_payment.id AS "paymentId",
            selected_payment.status AS "paymentStatus",
            selected_payment.amount AS "paymentAmount",
            selected_payment.payment_method AS "paymentMethod",
            selected_payment.paid_at AS "paymentPaidAt"
          FROM public.bookings b
          LEFT JOIN public.tour_departures td
            ON td.id = b.tour_departure_id
          LEFT JOIN public.tours t
            ON t.id = td.tour_id
          LEFT JOIN public.companies c
            ON c.id = t.company_id
          LEFT JOIN LATERAL (
              SELECT
                p.id,
                p.status,
                p.amount,
                p.payment_method,
                p.paid_at
              FROM public.payments p
              WHERE p.booking_id = b.id
              ORDER BY
                CASE WHEN p.status = 'SUCCESS' THEN 0 ELSE 1 END,
                p.created_at DESC,
                p.id DESC
              LIMIT 1
          ) selected_payment ON TRUE
          WHERE b.user_id = $1
          ORDER BY b.created_at DESC
        `,
        [userId],
      );

    return result.rows;
  }

  async findByCompanyId(
    companyId: number,
  ): Promise<CompanyBookingRecord[]> {
    const result =
      await this.databaseService.query<CompanyBookingRecord>(
        `
          SELECT
            b.id,
            b.user_id AS "userId",
            b.tour_departure_id AS "tourDepartureId",
            t.id AS "tourId",
            COALESCE(b.tour_title_snapshot, t.title) AS "tourTitle",
            COALESCE(b.duration_days_snapshot, t.duration_days) AS "durationDays",
            COALESCE(b.departure_date_snapshot, td.departure_date) AS "departureDate",
            COALESCE(b.currency_snapshot, 'VND') AS currency,
            CASE
              WHEN b.snapshot_version = 1 THEN 'SNAPSHOT_V1'
              ELSE 'LEGACY_LIVE'
            END AS "historicalDataSource",
            TO_CHAR(
              COALESCE(b.departure_date_snapshot, td.departure_date)
                + COALESCE(b.duration_days_snapshot, t.duration_days) - 1,
              'YYYY-MM-DD'
            ) AS "tourEndDate",
            (
              COALESCE(b.departure_date_snapshot, td.departure_date)
                + COALESCE(b.duration_days_snapshot, t.duration_days) - 1 <
                (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
            ) AS "canComplete",
            td.price_per_person AS "departurePrice",
            td.capacity AS "departureCapacity",
            td.status AS "departureStatus",
            b.guest_count AS "guestCount",
            b.unit_price AS "unitPrice",
            b.contact_name AS "contactName",
            b.contact_email AS "contactEmail",
            b.contact_phone AS "contactPhone",
            b.special_request AS "specialRequest",
            b.status,
            b.created_at AS "createdAt",
            b.updated_at AS "updatedAt",
            selected_payment.id AS "paymentId",
            selected_payment.status AS "paymentStatus",
            selected_payment.amount AS "paymentAmount",
            selected_payment.payment_method AS "paymentMethod",
            selected_payment.paid_at AS "paymentPaidAt"
          FROM public.bookings b
          INNER JOIN public.tour_departures td
            ON td.id = b.tour_departure_id
          INNER JOIN public.tours t
            ON t.id = td.tour_id
          LEFT JOIN LATERAL (
            SELECT
              p.id,
              p.status,
              p.amount,
              p.payment_method,
              p.paid_at
            FROM public.payments p
            WHERE p.booking_id = b.id
            ORDER BY
              CASE WHEN p.status = 'SUCCESS' THEN 0 ELSE 1 END,
              p.created_at DESC,
              p.id DESC
            LIMIT 1
          ) selected_payment ON TRUE
          WHERE t.company_id = $1
          ORDER BY b.created_at DESC
        `,
        [companyId],
      );

    return result.rows;
  }

  async findByIdAndCompanyId(
    id: number,
    companyId: number,
  ): Promise<CompanyBookingRecord | null> {
    const result =
      await this.databaseService.query<CompanyBookingRecord>(
        `
          SELECT
            b.id,
            b.user_id AS "userId",
            b.tour_departure_id AS "tourDepartureId",
            t.id AS "tourId",
            COALESCE(b.tour_title_snapshot, t.title) AS "tourTitle",
            COALESCE(b.duration_days_snapshot, t.duration_days) AS "durationDays",
            COALESCE(b.departure_date_snapshot, td.departure_date) AS "departureDate",
            COALESCE(b.currency_snapshot, 'VND') AS currency,
            CASE
              WHEN b.snapshot_version = 1 THEN 'SNAPSHOT_V1'
              ELSE 'LEGACY_LIVE'
            END AS "historicalDataSource",
            TO_CHAR(
              COALESCE(b.departure_date_snapshot, td.departure_date)
                + COALESCE(b.duration_days_snapshot, t.duration_days) - 1,
              'YYYY-MM-DD'
            ) AS "tourEndDate",
            (
              COALESCE(b.departure_date_snapshot, td.departure_date)
                + COALESCE(b.duration_days_snapshot, t.duration_days) - 1 <
                (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
            ) AS "canComplete",
            td.price_per_person AS "departurePrice",
            td.capacity AS "departureCapacity",
            td.status AS "departureStatus",
            b.guest_count AS "guestCount",
            b.unit_price AS "unitPrice",
            b.contact_name AS "contactName",
            b.contact_email AS "contactEmail",
            b.contact_phone AS "contactPhone",
            b.special_request AS "specialRequest",
            b.status,
            b.created_at AS "createdAt",
            b.updated_at AS "updatedAt",
            selected_payment.id AS "paymentId",
            selected_payment.status AS "paymentStatus",
            selected_payment.amount AS "paymentAmount",
            selected_payment.payment_method AS "paymentMethod",
            selected_payment.paid_at AS "paymentPaidAt"
          FROM public.bookings b
          INNER JOIN public.tour_departures td
            ON td.id = b.tour_departure_id
          INNER JOIN public.tours t
            ON t.id = td.tour_id
          LEFT JOIN LATERAL (
            SELECT
              p.id,
              p.status,
              p.amount,
              p.payment_method,
              p.paid_at
            FROM public.payments p
            WHERE p.booking_id = b.id
            ORDER BY
              CASE WHEN p.status = 'SUCCESS' THEN 0 ELSE 1 END,
              p.created_at DESC,
              p.id DESC
            LIMIT 1
          ) selected_payment ON TRUE
          WHERE b.id = $1
            AND t.company_id = $2
          LIMIT 1
        `,
        [id, companyId],
      );

    return result.rows[0] ?? null;
  }

  async hasSuccessfulPaymentByIdAndCompanyId(
    bookingId: number,
    companyId: number,
  ): Promise<boolean> {
    const result = await this.databaseService.query<{
      has_successful_payment: boolean;
    }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM public.bookings b
          INNER JOIN public.tour_departures td
            ON td.id = b.tour_departure_id
          INNER JOIN public.tours t
            ON t.id = td.tour_id
          INNER JOIN public.payments p
            ON p.booking_id = b.id
          WHERE b.id = $1
            AND t.company_id = $2
            AND p.status = 'SUCCESS'
        ) AS has_successful_payment
      `,
      [bookingId, companyId],
    );

    return result.rows[0]?.has_successful_payment ?? false;
  }

  async updateStatusByCompany(
    bookingId: number,
    companyId: number,
    status: BookingStatus,
    expectedStatus: BookingStatus,
  ): Promise<BookingRecord | null> {
    const result =
      await this.databaseService.query<BookingRecord>(
        `
          UPDATE public.bookings b
          SET
            status = $3,
            confirmed_at = CASE
              WHEN $3 = 'CONFIRMED' THEN COALESCE(b.confirmed_at, NOW())
              ELSE b.confirmed_at
            END,
            cancelled_at = CASE
              WHEN $3 = 'CANCELLED' THEN COALESCE(b.cancelled_at, NOW())
              ELSE b.cancelled_at
            END,
            completed_at = CASE
              WHEN $3 = 'COMPLETED' THEN COALESCE(b.completed_at, NOW())
              ELSE b.completed_at
            END,
            updated_at = NOW()
          FROM public.tour_departures td
          INNER JOIN public.tours t
            ON t.id = td.tour_id
          WHERE b.id = $1
            AND b.tour_departure_id = td.id
            AND t.company_id = $2
            AND b.status = $4
            AND (
              $3 <> 'COMPLETED'
              OR COALESCE(b.departure_date_snapshot, td.departure_date)
                + COALESCE(b.duration_days_snapshot, t.duration_days) - 1 <
                (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
            )
            AND (
              $3 <> 'CONFIRMED'
              OR EXISTS (
                SELECT 1
                FROM public.payments p
                WHERE p.booking_id = b.id
                  AND p.status = 'SUCCESS'
              )
            )
          RETURNING
            b.id,
            b.user_id AS "userId",
            b.tour_departure_id AS "tourDepartureId",
            b.guest_count AS "guestCount",
            b.unit_price AS "unitPrice",
            b.contact_name AS "contactName",
            b.contact_email AS "contactEmail",
            b.contact_phone AS "contactPhone",
            b.special_request AS "specialRequest",
            b.status,
            b.created_at AS "createdAt",
            b.updated_at AS "updatedAt",
            CASE
              WHEN b.snapshot_version = 1 THEN 'SNAPSHOT_V1'
              ELSE 'LEGACY_LIVE'
            END AS "historicalDataSource"
        `,
        [bookingId, companyId, status, expectedStatus],
      );

    return result.rows[0] ?? null;
  }

  async cancelPendingByCompany(
    bookingId: number,
    companyId: number,
    expectedStatus: BookingStatus,
  ): Promise<BookingRecord | null> {
    return this.cancelPending(
      bookingId,
      companyId,
      expectedStatus,
      'company',
    );
  }

  async cancelPendingByUser(
    bookingId: number,
    userId: number,
    expectedStatus: BookingStatus,
  ): Promise<BookingRecord | null> {
    return this.cancelPending(
      bookingId,
      userId,
      expectedStatus,
      'customer',
    );
  }

  private async cancelPending(
    bookingId: number,
    ownerId: number,
    expectedStatus: BookingStatus,
    ownerType: 'company' | 'customer',
  ): Promise<BookingRecord | null> {
    return this.databaseService.withTransaction(async (client) => {
      const ownershipClause =
        ownerType === 'company'
          ? 't.company_id = $2'
          : 'b.user_id = $2';
      const updateOwnershipClause =
        ownerType === 'company'
          ? `EXISTS (
              SELECT 1
              FROM public.tour_departures owned_departure
              INNER JOIN public.tours owned_tour
                ON owned_tour.id = owned_departure.tour_id
              WHERE owned_departure.id = b.tour_departure_id
                AND owned_tour.company_id = $2
            )`
          : 'b.user_id = $2';
      const ownershipJoins =
        ownerType === 'company'
          ? `
              INNER JOIN public.tour_departures td
                ON td.id = b.tour_departure_id
              INNER JOIN public.tours t
                ON t.id = td.tour_id
            `
          : '';
      const lockedBooking = await client.query<{ id: number }>(
        `
          SELECT b.id
          FROM public.bookings b
          ${ownershipJoins}
          WHERE b.id = $1
            AND ${ownershipClause}
          FOR UPDATE OF b
        `,
        [bookingId, ownerId],
      );

      if (!lockedBooking.rows[0]) {
        return null;
      }

      const lockedPayments = await client.query<{ id: number; paymentMethod: string; status: string }>(
        `
          SELECT p.id, p.payment_method AS "paymentMethod", p.status
          FROM public.payments p
          WHERE p.booking_id = $1
          ORDER BY p.id
          FOR UPDATE OF p
        `,
        [bookingId],
      );

      if (lockedPayments.rows.some((payment) => payment.paymentMethod === 'VNPAY' && payment.status === 'PENDING')) {
        throw new ConflictException('VNPay payment is awaiting verification; booking cannot be cancelled yet.');
      }

      const bookingResult = await client.query<BookingRecord>(
        `
          UPDATE public.bookings b
          SET
            status = 'CANCELLED',
            cancelled_at = NOW(),
            updated_at = NOW()
          WHERE b.id = $1
            AND ${updateOwnershipClause}
            AND b.status = $3
            AND $3 = 'PENDING'
            AND NOT EXISTS (
              SELECT 1
              FROM public.payments successful_payment
              WHERE successful_payment.booking_id = b.id
                AND successful_payment.status = 'SUCCESS'
            )
            AND NOT EXISTS (
              SELECT 1 FROM public.payments pending_vnpay
              WHERE pending_vnpay.booking_id = b.id
                AND pending_vnpay.payment_method = 'VNPAY'
                AND pending_vnpay.status = 'PENDING'
            )
          RETURNING
            b.id,
            b.user_id AS "userId",
            b.tour_departure_id AS "tourDepartureId",
            b.guest_count AS "guestCount",
            b.unit_price AS "unitPrice",
            b.contact_name AS "contactName",
            b.contact_email AS "contactEmail",
            b.contact_phone AS "contactPhone",
            b.special_request AS "specialRequest",
            b.status,
            b.created_at AS "createdAt",
            b.updated_at AS "updatedAt",
            CASE
              WHEN b.snapshot_version = 1 THEN 'SNAPSHOT_V1'
              ELSE 'LEGACY_LIVE'
            END AS "historicalDataSource"
        `,
        [bookingId, ownerId, expectedStatus],
      );

      const cancelledBooking = bookingResult.rows[0];

      if (!cancelledBooking) {
        return null;
      }

      await client.query(
        `
          UPDATE public.payments
          SET
            status = 'CANCELLED',
            updated_at = NOW()
          WHERE booking_id = $1
            AND status = 'PENDING'
        `,
        [bookingId],
      );

      return cancelledBooking;
    });
  }

  async updateStatus(
    id: number,
    status: BookingStatus,
  ): Promise<BookingRecord | null> {
    const result =
      await this.databaseService.query<BookingRecord>(
        `
          UPDATE public.bookings
          SET
            status = $2,
            updated_at = NOW()
          WHERE id = $1
          RETURNING
            id,
            user_id AS "userId",
            tour_departure_id AS "tourDepartureId",
            guest_count AS "guestCount",
            unit_price AS "unitPrice",
            contact_name AS "contactName",
            contact_email AS "contactEmail",
            contact_phone AS "contactPhone",
            special_request AS "specialRequest",
            status,
            created_at AS "createdAt",
            updated_at AS "updatedAt",
            CASE
              WHEN snapshot_version = 1 THEN 'SNAPSHOT_V1'
              ELSE 'LEGACY_LIVE'
            END AS "historicalDataSource"
        `,
        [id, status],
      );

    return result.rows[0] ?? null;
  }
}
