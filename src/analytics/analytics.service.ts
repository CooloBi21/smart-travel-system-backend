import { BadRequestException, Injectable } from '@nestjs/common';
import { AnalyticsRepository } from './repositories/analytics.repository';
import { buildDemandForecast } from './demand-forecast';

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly analyticsRepository: AnalyticsRepository,
  ) {}

  async getPlatformAnalytics() {
    const [
      overview,
      bookingStatuses,
      monthlyBookings,
    ] = await Promise.all([
      this.analyticsRepository.getPlatformOverview(),
      this.analyticsRepository.getBookingStatusStatistics(),
      this.analyticsRepository.getMonthlyBookings(),
    ]);

    return {
      overview: {
        totalBookings: Number(
          overview.total_bookings,
        ),

        confirmedBookings: Number(
          overview.confirmed_bookings,
        ),

        completedBookings: Number(
          overview.completed_bookings,
        ),

        cancelledBookings: Number(
          overview.cancelled_bookings,
        ),

        // Contract: null means unverified, not zero. Payment totals include test methods.
        totalRevenue: null,
        verifiedRealRevenue: null,

        totalBookingValue: Number(
          overview.total_booking_value ?? 0,
        ),

        successfulPaymentCount: Number(
          overview.successful_payment_count,
        ),

        totalSuccessfulPaymentValue: Number(
          overview.successful_payment_value ?? 0,
        ),
        simulatedPaymentValue: Number(overview.simulated_success_amount ?? 0),

        successfulPaymentsByMethod: {
          SIMULATED: {
            count: Number(overview.simulated_success_count),
            amount: Number(overview.simulated_success_amount ?? 0),
          },
          VNPAY: {
            count: Number(overview.vnpay_success_count),
            amount: Number(overview.vnpay_success_amount ?? 0),
          },
        },

        totalTours: Number(
          overview.total_tours,
        ),

        publishedTours: Number(
          overview.published_tours,
        ),

        totalCompanies: Number(
          overview.total_companies,
        ),

        activeCompanies: Number(
          overview.active_companies,
        ),

        totalCustomers: Number(
          overview.total_customers,
        ),
      },

      bookingStatuses: bookingStatuses.map(
        (item) => ({
          status: item.status,
          count: Number(item.booking_count),
        }),
      ),

      monthlyBookings: monthlyBookings.map(
        (item) => ({
          month: item.month,
          bookingCount: Number(
            item.booking_count,
          ),
          revenue: Number(
            item.revenue ?? 0,
          ),
        }),
      ),
    };
  }

  async getCompanyAnalytics(companyId: number) {
    if (!Number.isInteger(companyId) || companyId <= 0) {
      throw new BadRequestException(
        'Authenticated company is invalid.',
      );
    }

    const [
      overview,
      bookingStatuses,
      monthlyBookings,
    ] = await Promise.all([
      this.analyticsRepository.getCompanyOverview(companyId),
      this.analyticsRepository.getCompanyBookingStatusStatistics(
        companyId,
      ),
      this.analyticsRepository.getCompanyMonthlyBookings(companyId),
    ]);

    return {
      overview: {
        totalBookings: Number(overview.total_bookings),
        confirmedBookings: Number(overview.confirmed_bookings),
        completedBookings: Number(overview.completed_bookings),
        cancelledBookings: Number(overview.cancelled_bookings),
        totalRevenue: null,
        verifiedRealRevenue: null,
        totalSuccessfulPaymentValue: Number(overview.successful_payment_value ?? 0),
        simulatedPaymentValue: Number(overview.simulated_success_amount ?? 0),
        simulatedPaymentCount: Number(overview.simulated_success_count ?? 0),
        totalBookingValue: Number(
          overview.total_booking_value ?? 0,
        ),
        successfulPaymentCount: Number(
          overview.successful_payment_count,
        ),
        pendingUnpaidBookings: Number(
          overview.pending_unpaid_bookings,
        ),
        totalTours: Number(overview.total_tours),
        publishedTours: Number(overview.published_tours),
      },

      bookingStatuses: bookingStatuses.map((item) => ({
        status: item.status,
        count: Number(item.booking_count),
      })),

      monthlyBookings: monthlyBookings.map((item) => ({
        month: item.month,
        bookingCount: Number(item.booking_count),
        revenue: Number(item.revenue ?? 0),
      })),
    };
  }

  getPlatformForecast() {
    return this.getSyntheticForecast(null);
  }

  getCompanyForecast(companyId: number) {
    if (!Number.isSafeInteger(companyId) || companyId <= 0) {
      throw new BadRequestException('Authenticated company is invalid.');
    }
    return this.getSyntheticForecast(companyId);
  }

  private async getSyntheticForecast(companyId: number | null) {
    // Explicitly opt in on LOCAL TEST only. No live or external data.
    if (process.env.NODE_ENV !== 'test' || process.env.STS_FORECAST_ENABLED !== 'true') {
      return { status: 'DISABLED', reason: 'LOCAL_TEST_ONLY', forecast: null };
    }
    const rows = await this.analyticsRepository.getSyntheticDailyDemand(companyId);
    if (!rows.length || rows.some(row => row.allowed !== true)) {
      return { status: 'UNAVAILABLE', reason: 'UNSAFE_TEST_DATABASE', forecast: null };
    }
    try {
      return buildDemandForecast(rows, companyId);
    } catch {
      return { status: 'UNAVAILABLE', reason: 'INVALID_SYNTHETIC_COVERAGE', forecast: null };
    }
  }
}
