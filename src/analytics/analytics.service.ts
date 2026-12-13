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
      insights,
    ] = await Promise.all([
      this.analyticsRepository.getPlatformOverview(),
      this.analyticsRepository.getBookingStatusStatistics(),
      this.analyticsRepository.getMonthlyBookings(),
      this.getDashboardInsights(null),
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
      insights,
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
      insights,
    ] = await Promise.all([
      this.analyticsRepository.getCompanyOverview(companyId),
      this.analyticsRepository.getCompanyBookingStatusStatistics(
        companyId,
      ),
      this.analyticsRepository.getCompanyMonthlyBookings(companyId),
      this.getDashboardInsights(companyId),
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
      insights,
    };
  }

  private async getDashboardInsights(companyId: number | null) {
    const [bookingTrend, topTours, topDestinations, sentimentRows, behaviorRows] = await Promise.all([
      this.analyticsRepository.getBookingTrend(companyId),
      this.analyticsRepository.getTopTours(companyId),
      this.analyticsRepository.getTopDestinations(companyId),
      this.analyticsRepository.getSentimentDistribution(companyId),
      this.analyticsRepository.getBehaviorSummary(companyId),
    ]);
    const labels = ['POSITIVE', 'NEUTRAL', 'NEGATIVE', 'UNANALYZED'] as const;
    const sentimentCount = Object.fromEntries(
      labels.map((label) => [label, Number(sentimentRows.find((row) => row.label === label)?.review_count ?? 0)]),
    );
    const totalReviews = labels.reduce((total, label) => total + sentimentCount[label], 0);
    const analyzedReviews = totalReviews - sentimentCount.UNANALYZED;
    const behaviorCount = Object.fromEntries(
      ['VIEW', 'FAVORITE', 'UNFAVORITE', 'BOOKING'].map((action) => [
        action, Number(behaviorRows.find((row) => row.action_type === action)?.event_count ?? 0),
      ]),
    );

    return {
      bookingTrend: bookingTrend.map((row) => ({
        month: row.month, bookingCount: Number(row.booking_count),
      })).reverse(),
      topTours: topTours.map((row) => ({
        tourId: Number(row.tour_id), title: row.title, destinationName: row.destination_name,
        bookingCount: Number(row.booking_count), viewCount: Number(row.view_count),
        favoriteCount: Number(row.favorite_count),
      })),
      topDestinations: topDestinations.map((row) => ({
        destinationId: Number(row.destination_id), name: row.name,
        bookingCount: Number(row.booking_count),
      })),
      sentiment: {
        totalReviews, analyzedReviews, unanalyzedReviews: sentimentCount.UNANALYZED,
        distribution: labels.map((label) => ({
          label, count: sentimentCount[label],
          percentage: totalReviews > 0 ? Number((sentimentCount[label] * 100 / totalReviews).toFixed(1)) : null,
        })),
        percentageBase: 'TOTAL_REVIEWS',
      },
      behavior: {
        scope: 'TOUR_LINKED_EVENTS',
        viewEvents: behaviorCount.VIEW,
        favoriteEvents: behaviorCount.FAVORITE,
        unfavoriteEvents: behaviorCount.UNFAVORITE,
        bookingEvents: behaviorCount.BOOKING,
      },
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
