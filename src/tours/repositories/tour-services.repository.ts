import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';
import {
  TourServiceCategory,
} from '../dto/replace-tour-services.dto';
import { TourStatus } from './tours.repository';

export interface TourServiceRecord {
  id: number;
  tourId: number;
  name: string;
  description: string | null;
  category: TourServiceCategory;
  isIncluded: boolean;
  displayOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReplaceTourServiceInput {
  name: string;
  description: string | null;
  category: TourServiceCategory;
  isIncluded: boolean;
  displayOrder: number;
}

export interface TourServicesManagementRecord {
  services: TourServiceRecord[];
  status: TourStatus;
  hasBookingHistory: boolean;
}

export type ReplaceTourServicesResult =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'INVALID_STATUS'; status: TourStatus }
  | { outcome: 'HAS_BOOKING_HISTORY' }
  | { outcome: 'WRITE_CONFLICT' }
  | { outcome: 'SUCCESS'; services: TourServiceRecord[] };

@Injectable()
export class TourServicesRepository {
  constructor(
    private readonly databaseService: DatabaseService,
  ) {}

  async findPublicByTourSlugs(
    companySlug: string,
    tourSlug: string,
  ): Promise<TourServiceRecord[] | null> {
    const tour = await this.databaseService.query<{ id: number }>(
      `
        SELECT t.id
        FROM public.tours t
        INNER JOIN public.companies c ON c.id = t.company_id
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
  ): Promise<TourServicesManagementRecord | null> {
    const result = await this.databaseService.query<{
      id: number;
      status: TourStatus;
      has_booking_history: boolean;
    }>(
      `
        SELECT
          t.id,
          t.status,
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
    const tour = result.rows[0];

    if (!tour) return null;
    return {
      services: await this.findByTourId(tourId),
      status: tour.status,
      hasBookingHistory: tour.has_booking_history,
    };
  }

  async replaceByTourAndCompany(
    tourId: number,
    companyId: number,
    services: ReplaceTourServiceInput[],
  ): Promise<ReplaceTourServicesResult> {
    return this.databaseService.withTransaction(async (client) => {
      const locked = await client.query<{ id: number; status: TourStatus }>(
        `
          SELECT id, status
          FROM public.tours
          WHERE id = $1
            AND company_id = $2
          FOR UPDATE
        `,
        [tourId, companyId],
      );
      const tour = locked.rows[0];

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

      await client.query(
        `
          DELETE FROM public.tour_services ts
          WHERE ts.tour_id = $1
            AND EXISTS (
              SELECT 1
              FROM public.tours t
              WHERE t.id = ts.tour_id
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

      for (const service of services) {
        const inserted = await client.query(
          `
            INSERT INTO public.tour_services (
              tour_id, name, description, category, is_included, display_order
            )
            SELECT t.id, $3, $4, $5, $6, $7
            FROM public.tours t
            WHERE t.id = $1
              AND t.company_id = $2
              AND t.status IN ('DRAFT', 'PAUSED')
              AND NOT EXISTS (
                SELECT 1
                FROM public.tour_departures td
                INNER JOIN public.bookings b
                  ON b.tour_departure_id = td.id
                WHERE td.tour_id = t.id
              )
          `,
          [
            tourId,
            companyId,
            service.name,
            service.description,
            service.category,
            service.isIncluded,
            service.displayOrder,
          ],
        );

        if (inserted.rowCount !== 1) return { outcome: 'WRITE_CONFLICT' };
      }

      return {
        outcome: 'SUCCESS',
        services: await this.findByTourId(tourId, client),
      };
    });
  }

  private async findByTourId(
    tourId: number,
    client?: PoolClient,
  ): Promise<TourServiceRecord[]> {
    const query = client?.query.bind(client) ??
      this.databaseService.query.bind(this.databaseService);
    const result = await query(
      `
        SELECT
          id, tour_id, name, description, category,
          is_included, display_order, created_at, updated_at
        FROM public.tour_services
        WHERE tour_id = $1
        ORDER BY display_order ASC, id ASC
      `,
      [tourId],
    );

    return result.rows.map((row: Record<string, unknown>) => ({
      id: Number(row.id),
      tourId: Number(row.tour_id),
      name: String(row.name),
      description: row.description ? String(row.description) : null,
      category: row.category as TourServiceCategory,
      isIncluded: Boolean(row.is_included),
      displayOrder: Number(row.display_order),
      createdAt: row.created_at as Date,
      updatedAt: row.updated_at as Date,
    }));
  }
}
