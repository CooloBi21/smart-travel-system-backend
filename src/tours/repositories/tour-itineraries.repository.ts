import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';
import { TourStatus } from './tours.repository';

export interface TourItineraryRecord {
  id: number;
  tourId: number;
  dayNumber: number;
  title: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReplaceItineraryDayInput {
  dayNumber: number;
  title: string;
  description: string;
}

export interface TourItineraryManagementRecord {
  itinerary: TourItineraryRecord[];
  status: TourStatus;
  durationDays: number;
  hasBookingHistory: boolean;
}

export type ReplaceItineraryResult =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'INVALID_STATUS'; status: TourStatus }
  | { outcome: 'DAY_OUT_OF_RANGE'; durationDays: number }
  | { outcome: 'HAS_BOOKING_HISTORY' }
  | { outcome: 'WRITE_CONFLICT' }
  | { outcome: 'SUCCESS'; itinerary: TourItineraryRecord[] };

@Injectable()
export class TourItinerariesRepository {
  constructor(
    private readonly databaseService: DatabaseService,
  ) {}

  async findPublicByTourSlugs(
    companySlug: string,
    tourSlug: string,
  ): Promise<TourItineraryRecord[] | null> {
    const tour = await this.databaseService.query<{ id: number }>(
      `
        SELECT t.id
        FROM public.tours t
        INNER JOIN public.companies c
          ON c.id = t.company_id
        WHERE c.slug = $1
          AND t.slug = $2
          AND c.status = 'ACTIVE'
          AND t.status = 'PUBLISHED'
        LIMIT 1
      `,
      [companySlug, tourSlug],
    );

    if (!tour.rows[0]) return null;
    return this.findByTourId(tour.rows[0].id);
  }

  async findByTourAndCompany(
    tourId: number,
    companyId: number,
  ): Promise<TourItineraryManagementRecord | null> {
    const tour = await this.databaseService.query<{
      id: number;
      status: TourStatus;
      duration_days: number;
      has_booking_history: boolean;
    }>(
      `
        SELECT
          t.id,
          t.status,
          t.duration_days,
          EXISTS (
            SELECT 1
            FROM public.tour_departures td
            INNER JOIN public.bookings b
              ON b.tour_departure_id = td.id
            WHERE td.tour_id = t.id
          ) AS has_booking_history
        FROM public.tours t
        WHERE t.id = $1
          AND t.company_id = $2
        LIMIT 1
      `,
      [tourId, companyId],
    );

    if (!tour.rows[0]) return null;
    return {
      itinerary: await this.findByTourId(tourId),
      status: tour.rows[0].status,
      durationDays: tour.rows[0].duration_days,
      hasBookingHistory: tour.rows[0].has_booking_history,
    };
  }

  async replaceByTourAndCompany(
    tourId: number,
    companyId: number,
    days: ReplaceItineraryDayInput[],
  ): Promise<ReplaceItineraryResult> {
    return this.databaseService.withTransaction(async (client) => {
      const lockedTour = await client.query<{
        id: number;
        duration_days: number;
        status: TourStatus;
      }>(
        `
          SELECT id, duration_days, status
          FROM public.tours
          WHERE id = $1
            AND company_id = $2
          FOR UPDATE
        `,
        [tourId, companyId],
      );
      const tour = lockedTour.rows[0];

      if (!tour) return { outcome: 'NOT_FOUND' };
      if (tour.status !== 'DRAFT' && tour.status !== 'PAUSED') {
        return { outcome: 'INVALID_STATUS', status: tour.status };
      }

      const bookingHistory = await client.query<{ exists: boolean }>(
        `
          SELECT EXISTS (
            SELECT 1
            FROM public.tour_departures td
            INNER JOIN public.bookings b
              ON b.tour_departure_id = td.id
            WHERE td.tour_id = $1
          ) AS exists
        `,
        [tourId],
      );

      if (bookingHistory.rows[0]?.exists) {
        return { outcome: 'HAS_BOOKING_HISTORY' };
      }

      if (days.some((day) => day.dayNumber > tour.duration_days)) {
        return {
          outcome: 'DAY_OUT_OF_RANGE',
          durationDays: tour.duration_days,
        };
      }

      await client.query(
        `
          DELETE FROM public.tour_itineraries ti
          WHERE ti.tour_id = $1
            AND EXISTS (
              SELECT 1
              FROM public.tours t
              WHERE t.id = ti.tour_id
                AND t.company_id = $2
                AND t.status IN ('DRAFT', 'PAUSED')
                AND NOT EXISTS (
                  SELECT 1
                  FROM public.tour_departures td
                  INNER JOIN public.bookings b
                    ON b.tour_departure_id = td.id
                  WHERE td.tour_id = t.id
                )
            )
        `,
        [tourId, companyId],
      );

      for (const day of days) {
        const inserted = await client.query(
          `
            INSERT INTO public.tour_itineraries (
              tour_id,
              day_number,
              title,
              description
            )
            SELECT t.id, $3, $4, $5
            FROM public.tours t
            WHERE t.id = $1
              AND t.company_id = $2
              AND t.status IN ('DRAFT', 'PAUSED')
              AND $3 <= t.duration_days
              AND NOT EXISTS (
                SELECT 1
                FROM public.tour_departures td
                INNER JOIN public.bookings b
                  ON b.tour_departure_id = td.id
                WHERE td.tour_id = t.id
              )
          `,
          [tourId, companyId, day.dayNumber, day.title, day.description],
        );

        if (inserted.rowCount !== 1) {
          return { outcome: 'WRITE_CONFLICT' };
        }
      }

      return {
        outcome: 'SUCCESS',
        itinerary: await this.findByTourId(tourId, client),
      };
    });
  }

  private async findByTourId(
    tourId: number,
    client?: PoolClient,
  ): Promise<TourItineraryRecord[]> {
    const query = client?.query.bind(client) ?? this.databaseService.query.bind(this.databaseService);
    const result = await query(
      `
        SELECT id, tour_id, day_number, title, description, created_at, updated_at
        FROM public.tour_itineraries
        WHERE tour_id = $1
        ORDER BY day_number ASC, id ASC
      `,
      [tourId],
    );

    return result.rows.map((row: Record<string, unknown>) => ({
      id: Number(row.id),
      tourId: Number(row.tour_id),
      dayNumber: Number(row.day_number),
      title: String(row.title),
      description: String(row.description),
      createdAt: row.created_at as Date,
      updatedAt: row.updated_at as Date,
    }));
  }
}
