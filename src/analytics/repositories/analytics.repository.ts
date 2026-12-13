import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';

@Injectable()
export class AnalyticsRepository {
  constructor(
    private readonly databaseService: DatabaseService,
  ) {}

  async getPlatformOverview() {
    const result = await this.databaseService.query<{
      total_bookings: string;
      confirmed_bookings: string;
      completed_bookings: string;
      cancelled_bookings: string;
      successful_payment_value: string | null;
      total_booking_value: string | null;
      successful_payment_count: string;
      simulated_success_count: string;
      simulated_success_amount: string | null;
      vnpay_success_count: string;
      vnpay_success_amount: string | null;
      total_tours: string;
      published_tours: string;
      total_companies: string;
      active_companies: string;
      total_customers: string;
    }>(
      `
        WITH successful_payments AS (
          SELECT DISTINCT ON (p.booking_id)
            p.booking_id,
            p.amount,
            p.payment_method
          FROM public.payments p
          WHERE p.status = 'SUCCESS'
          ORDER BY p.booking_id, p.paid_at DESC NULLS LAST, p.id DESC
        )
        SELECT
          (
            SELECT COUNT(*)
            FROM bookings
          ) AS total_bookings,

          (
            SELECT COUNT(*)
            FROM bookings
            WHERE status = 'CONFIRMED'
          ) AS confirmed_bookings,

          (
            SELECT COUNT(*)
            FROM bookings
            WHERE status = 'COMPLETED'
          ) AS completed_bookings,

          (
            SELECT COUNT(*)
            FROM bookings
            WHERE status = 'CANCELLED'
          ) AS cancelled_bookings,

          (
            SELECT COALESCE(SUM(b.guest_count * b.unit_price), 0)
            FROM public.bookings b
          ) AS total_booking_value,

          (
            SELECT COUNT(*)
            FROM successful_payments
          ) AS successful_payment_count,

          (
            SELECT COALESCE(SUM(p.amount), 0)
            FROM successful_payments p
          ) AS successful_payment_value,

          (
            SELECT COUNT(*)
            FROM successful_payments p
            WHERE p.payment_method = 'SIMULATED'
          ) AS simulated_success_count,

          (
            SELECT COALESCE(SUM(p.amount), 0)
            FROM successful_payments p
            WHERE p.payment_method = 'SIMULATED'
          ) AS simulated_success_amount,

          (
            SELECT COUNT(*)
            FROM successful_payments p
            WHERE p.payment_method = 'VNPAY'
          ) AS vnpay_success_count,

          (
            SELECT COALESCE(SUM(p.amount), 0)
            FROM successful_payments p
            WHERE p.payment_method = 'VNPAY'
          ) AS vnpay_success_amount,

          (
            SELECT COUNT(*)
            FROM tours
          ) AS total_tours,

          (
            SELECT COUNT(*)
            FROM tours
            WHERE status = 'PUBLISHED'
          ) AS published_tours,

          (
            SELECT COUNT(*)
            FROM companies
          ) AS total_companies,

          (
            SELECT COUNT(*)
            FROM companies
            WHERE status = 'ACTIVE'
          ) AS active_companies,

          (
            SELECT COUNT(*)
            FROM users
            WHERE role_id = (
              SELECT id
              FROM roles
              WHERE code = 'CUSTOMER'
              LIMIT 1
            )
          ) AS total_customers
      `,
    );

    return result.rows[0];
  }

  async getBookingStatusStatistics() {
    const result = await this.databaseService.query<{
      status: string;
      booking_count: string;
    }>(
      `
        SELECT
          status,
          COUNT(*) AS booking_count
        FROM bookings
        GROUP BY status
        ORDER BY status
      `,
    );

    return result.rows;
  }

  async getMonthlyBookings() {
    const result = await this.databaseService.query<{
      month: string;
      booking_count: string;
      revenue: string | null;
    }>(
      `
        SELECT
          TO_CHAR(
            DATE_TRUNC('month', created_at),
            'YYYY-MM'
          ) AS month,

          COUNT(*) AS booking_count,

          COALESCE(
            SUM(
              guest_count * unit_price
            ) FILTER (
              WHERE status IN (
                'CONFIRMED',
                'COMPLETED'
              )
            ),
            0
          ) AS revenue

        FROM bookings

        GROUP BY DATE_TRUNC(
          'month',
          created_at
        )

        ORDER BY DATE_TRUNC(
          'month',
          created_at
        )
      `,
    );

    return result.rows;
  }

  async getCompanyOverview(companyId: number) {
    const result = await this.databaseService.query<{
      total_bookings: string;
      confirmed_bookings: string;
      completed_bookings: string;
      cancelled_bookings: string;
      successful_payment_value: string | null;
      total_booking_value: string | null;
      successful_payment_count: string;
      pending_unpaid_bookings: string;
      simulated_success_amount: string | null;
      simulated_success_count: string;
      total_tours: string;
      published_tours: string;
    }>(
      `
        SELECT
          (
            SELECT COUNT(*)
            FROM public.bookings b
            INNER JOIN public.tour_departures td
              ON td.id = b.tour_departure_id
            INNER JOIN public.tours t
              ON t.id = td.tour_id
            WHERE t.company_id = $1
          ) AS total_bookings,

          (
            SELECT COUNT(*)
            FROM public.bookings b
            INNER JOIN public.tour_departures td
              ON td.id = b.tour_departure_id
            INNER JOIN public.tours t
              ON t.id = td.tour_id
            WHERE t.company_id = $1
              AND b.status = 'CONFIRMED'
          ) AS confirmed_bookings,

          (
            SELECT COUNT(*)
            FROM public.bookings b
            INNER JOIN public.tour_departures td
              ON td.id = b.tour_departure_id
            INNER JOIN public.tours t
              ON t.id = td.tour_id
            WHERE t.company_id = $1
              AND b.status = 'COMPLETED'
          ) AS completed_bookings,

          (
            SELECT COUNT(*)
            FROM public.bookings b
            INNER JOIN public.tour_departures td
              ON td.id = b.tour_departure_id
            INNER JOIN public.tours t
              ON t.id = td.tour_id
            WHERE t.company_id = $1
              AND b.status = 'CANCELLED'
          ) AS cancelled_bookings,

          (
            SELECT COALESCE(SUM(b.guest_count * b.unit_price), 0)
            FROM public.bookings b
            INNER JOIN public.tour_departures td
              ON td.id = b.tour_departure_id
            INNER JOIN public.tours t
              ON t.id = td.tour_id
            WHERE t.company_id = $1
          ) AS total_booking_value,

          (
            SELECT COALESCE(SUM(p.amount), 0)
            FROM public.payments p
            INNER JOIN public.bookings b
              ON b.id = p.booking_id
            INNER JOIN public.tour_departures td
              ON td.id = b.tour_departure_id
            INNER JOIN public.tours t
              ON t.id = td.tour_id
            WHERE t.company_id = $1
              AND p.status = 'SUCCESS'
          ) AS successful_payment_value,

          (
            SELECT COALESCE(SUM(p.amount), 0)
            FROM public.payments p
            INNER JOIN public.bookings b ON b.id=p.booking_id
            INNER JOIN public.tour_departures td ON td.id=b.tour_departure_id
            INNER JOIN public.tours t ON t.id=td.tour_id
            WHERE t.company_id=$1 AND p.status='SUCCESS' AND p.payment_method='SIMULATED'
          ) AS simulated_success_amount,

          (
            SELECT COUNT(*)
            FROM public.payments p
            INNER JOIN public.bookings b ON b.id=p.booking_id
            INNER JOIN public.tour_departures td ON td.id=b.tour_departure_id
            INNER JOIN public.tours t ON t.id=td.tour_id
            WHERE t.company_id=$1 AND p.status='SUCCESS' AND p.payment_method='SIMULATED'
          ) AS simulated_success_count,

          (
            SELECT COUNT(*)
            FROM public.payments p
            INNER JOIN public.bookings b ON b.id = p.booking_id
            INNER JOIN public.tour_departures td
              ON td.id = b.tour_departure_id
            INNER JOIN public.tours t ON t.id = td.tour_id
            WHERE t.company_id = $1
              AND p.status = 'SUCCESS'
          ) AS successful_payment_count,

          (
            SELECT COUNT(*)
            FROM public.bookings b
            INNER JOIN public.tour_departures td
              ON td.id = b.tour_departure_id
            INNER JOIN public.tours t ON t.id = td.tour_id
            WHERE t.company_id = $1
              AND b.status = 'PENDING'
              AND NOT EXISTS (
                SELECT 1 FROM public.payments p
                WHERE p.booking_id = b.id
                  AND p.status = 'SUCCESS'
              )
          ) AS pending_unpaid_bookings,

          (
            SELECT COUNT(*)
            FROM public.tours t
            WHERE t.company_id = $1
          ) AS total_tours,

          (
            SELECT COUNT(*)
            FROM public.tours t
            WHERE t.company_id = $1
              AND t.status = 'PUBLISHED'
          ) AS published_tours
      `,
      [companyId],
    );

    return result.rows[0];
  }

  async getCompanyBookingStatusStatistics(companyId: number) {
    const result = await this.databaseService.query<{
      status: string;
      booking_count: string;
    }>(
      `
        SELECT
          b.status,
          COUNT(*) AS booking_count
        FROM public.bookings b
        INNER JOIN public.tour_departures td
          ON td.id = b.tour_departure_id
        INNER JOIN public.tours t
          ON t.id = td.tour_id
        WHERE t.company_id = $1
        GROUP BY b.status
        ORDER BY b.status
      `,
      [companyId],
    );

    return result.rows;
  }

  async getCompanyMonthlyBookings(companyId: number) {
    const result = await this.databaseService.query<{
      month: string;
      booking_count: string;
      revenue: string | null;
    }>(
      `
        WITH monthly_bookings AS (
          SELECT
            DATE_TRUNC(
              'month',
              b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'
            ) AS month,
            COUNT(*) AS booking_count
          FROM public.bookings b
          INNER JOIN public.tour_departures td
            ON td.id = b.tour_departure_id
          INNER JOIN public.tours t
            ON t.id = td.tour_id
          WHERE t.company_id = $1
          GROUP BY DATE_TRUNC(
            'month',
            b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'
          )
        ),

        monthly_revenue AS (
          SELECT
            DATE_TRUNC(
              'month',
              p.paid_at AT TIME ZONE 'Asia/Ho_Chi_Minh'
            ) AS month,
            SUM(p.amount) AS revenue
          FROM public.payments p
          INNER JOIN public.bookings b
            ON b.id = p.booking_id
          INNER JOIN public.tour_departures td
            ON td.id = b.tour_departure_id
          INNER JOIN public.tours t
            ON t.id = td.tour_id
          WHERE t.company_id = $1
            AND p.status = 'SUCCESS'
            AND p.paid_at IS NOT NULL
          GROUP BY DATE_TRUNC(
            'month',
            p.paid_at AT TIME ZONE 'Asia/Ho_Chi_Minh'
          )
        )

        SELECT
          TO_CHAR(
            COALESCE(mb.month, mr.month),
            'YYYY-MM'
          ) AS month,
          COALESCE(mb.booking_count, 0) AS booking_count,
          COALESCE(mr.revenue, 0) AS revenue
        FROM monthly_bookings mb
        FULL OUTER JOIN monthly_revenue mr
          ON mb.month = mr.month
        ORDER BY COALESCE(mb.month, mr.month)
      `,
      [companyId],
    );

    return result.rows;
  }

  async getSyntheticDailyDemand(companyId: number | null) {
    // Guard and data read use the same SQL statement / connection.
    const result = await this.databaseService.query<{
      allowed: boolean;
      day: string | null;
      n: number | null;
    }>(
      `WITH identity AS MATERIALIZED (
         SELECT current_database() = 'smart_travel_system_v2_data03_test'
           AND COALESCE(host(inet_server_addr()) IN ('127.0.0.1', '::1'), false)
           AND COALESCE(host(inet_client_addr()) IN ('127.0.0.1', '::1'), false)
           AS allowed
       )
       SELECT i.allowed, demand.day, demand.n
       FROM identity i
       LEFT JOIN LATERAL (
         SELECT to_char((b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') AS day,
                COUNT(*)::int AS n
         FROM public.bookings b
         JOIN public.users u ON u.id = b.user_id
         JOIN public.tour_departures td ON td.id = b.tour_departure_id
         JOIN public.tours t ON t.id = td.tour_id
         WHERE i.allowed
           AND b.special_request = 'sts-data04-synthetic'
           AND u.email LIKE 'sts-data04-synthetic-%@example.invalid'
           AND ($1::bigint IS NULL OR t.company_id = $1::bigint)
         GROUP BY 1
       ) demand ON i.allowed
       ORDER BY demand.day`,
      [companyId],
    );
    return result.rows;
  }

  async getTopTours(companyId: number | null) {
    const result = await this.databaseService.query<{
      tour_id: number; title: string; destination_name: string;
      booking_count: string; view_count: string; favorite_count: string;
    }>(`
      WITH booked AS (
        SELECT td.tour_id, COUNT(*) AS booking_count
        FROM public.bookings b
        JOIN public.tour_departures td ON td.id = b.tour_departure_id
        GROUP BY td.tour_id
      ), viewed AS (
        SELECT tour_id, COUNT(*) AS view_count
        FROM public.behavior_logs
        WHERE action_type = 'VIEW' AND tour_id IS NOT NULL
        GROUP BY tour_id
      ), favored AS (
        SELECT tour_id, COUNT(*) AS favorite_count
        FROM public.favorites
        GROUP BY tour_id
      )
      SELECT t.id AS tour_id, t.title, d.name AS destination_name,
        COALESCE(b.booking_count, 0) AS booking_count,
        COALESCE(v.view_count, 0) AS view_count,
        COALESCE(f.favorite_count, 0) AS favorite_count
      FROM public.tours t
      JOIN public.destinations d ON d.id = t.destination_id
      LEFT JOIN booked b ON b.tour_id = t.id
      LEFT JOIN viewed v ON v.tour_id = t.id
      LEFT JOIN favored f ON f.tour_id = t.id
      WHERE ($1::integer IS NULL OR t.company_id = $1)
        AND (COALESCE(b.booking_count, 0) > 0 OR COALESCE(v.view_count, 0) > 0
          OR COALESCE(f.favorite_count, 0) > 0)
      ORDER BY booking_count DESC, view_count DESC, favorite_count DESC, t.id
      LIMIT 5
    `, [companyId]);
    return result.rows;
  }

  async getBookingTrend(companyId: number | null) {
    const result = await this.databaseService.query<{
      month: string; booking_count: string;
    }>(`
      SELECT TO_CHAR(DATE_TRUNC('month', b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'),
        'YYYY-MM') AS month, COUNT(*) AS booking_count
      FROM public.bookings b
      JOIN public.tour_departures td ON td.id = b.tour_departure_id
      JOIN public.tours t ON t.id = td.tour_id
      WHERE ($1::integer IS NULL OR t.company_id = $1)
      GROUP BY DATE_TRUNC('month', b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')
      ORDER BY month DESC
      LIMIT 6
    `, [companyId]);
    return result.rows;
  }

  async getTopDestinations(companyId: number | null) {
    const result = await this.databaseService.query<{
      destination_id: number; name: string; booking_count: string;
    }>(`
      SELECT d.id AS destination_id, d.name, COUNT(*) AS booking_count
      FROM public.bookings b
      JOIN public.tour_departures td ON td.id = b.tour_departure_id
      JOIN public.tours t ON t.id = td.tour_id
      JOIN public.destinations d ON d.id = t.destination_id
      WHERE ($1::integer IS NULL OR t.company_id = $1)
      GROUP BY d.id, d.name
      ORDER BY booking_count DESC, d.id
      LIMIT 5
    `, [companyId]);
    return result.rows;
  }

  async getSentimentDistribution(companyId: number | null) {
    const result = await this.databaseService.query<{
      label: string; review_count: string;
    }>(`
      SELECT COALESCE(r.sentiment_label, 'UNANALYZED') AS label,
        COUNT(*) AS review_count
      FROM public.reviews r
      JOIN public.bookings b ON b.id = r.booking_id
      JOIN public.tour_departures td ON td.id = b.tour_departure_id
      JOIN public.tours t ON t.id = td.tour_id
      WHERE ($1::integer IS NULL OR t.company_id = $1)
      GROUP BY COALESCE(r.sentiment_label, 'UNANALYZED')
    `, [companyId]);
    return result.rows;
  }

  async getBehaviorSummary(companyId: number | null) {
    const result = await this.databaseService.query<{
      action_type: string; event_count: string;
    }>(`
      SELECT l.action_type, COUNT(*) AS event_count
      FROM public.behavior_logs l
      JOIN public.tours t ON t.id = l.tour_id
      WHERE ($1::integer IS NULL OR t.company_id = $1)
        AND l.action_type IN ('VIEW', 'FAVORITE', 'UNFAVORITE', 'BOOKING')
      GROUP BY l.action_type
    `, [companyId]);
    return result.rows;
  }
}
