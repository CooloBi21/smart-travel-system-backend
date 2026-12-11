import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';
import { requireActiveTravelStyle } from '../../travel-styles/travel-style.validation';

export interface UserPreferenceRecord {
  userId: number;
  preferredCategoryId: number | null;
  preferredDestinationId: number | null;
  budgetMin: number;
  budgetMax: number | null;
  preferredDurationDays: number | null;
  travelStyle: string | null;
  travelWith: string | null;
}

export interface CompletedTourHistoryRecord {
  bookingId: number;
  bookingStatus: 'CONFIRMED' | 'COMPLETED';
  tourId: number;
  destinationId: number;
  categoryId: number;
  durationDays: number;
  travelStyle: string;
  completedAt: string;
  reviewRating: number | null;
}

export interface FavoriteRecord {
  tourId: number;
  createdAt: string;
}

export interface BehaviorSignalRecord {
  tourId: number | null;
  actionType: string;
  durationSeconds: number | null;
  createdAt: string;
}

export interface CandidateTourRecord {
  tourId: number;
  companyId: number;
  companyName: string;
  companySlug: string;

  destinationId: number;
  destinationName: string;

  categoryId: number;
  categoryCode: string;

  title: string;
  slug: string;
  description: string | null;
  itineraryText: string | null;
  servicesText: string | null;

  durationDays: number;
  travelStyle: string;
  status: string;

  minPrice: number | null;
  primaryImageUrl: string | null;
  popularityCount: number;
}

export interface TourEmbeddingCacheRecord {
  embedding: number[];
}

export interface CreateRecommendationRunData {
  userId: number;
  algorithmCode: string;
  algorithmVersion: string;
  context: Record<string, unknown>;
}

export interface CreateRecommendationItemData {
  tourId: number;
  rankPosition: number;
  score: number;
  reason: string;
}

@Injectable()
export class RecommendationRepository {
  constructor(
    private readonly databaseService: DatabaseService,
  ) {}

  async getUserPreferences(
    userId: number,
  ): Promise<UserPreferenceRecord | null> {
    const result =
      await this.databaseService.query<UserPreferenceRecord>(
        `
        SELECT
            user_id AS "userId",
            preferred_category_id AS "preferredCategoryId",
            preferred_destination_id AS "preferredDestinationId",
            budget_min AS "budgetMin",
            budget_max AS "budgetMax",
            preferred_duration_days AS "preferredDurationDays",
            travel_style AS "travelStyle",
            travel_with AS "travelWith"
        FROM public.user_preferences
        WHERE user_id = $1
        LIMIT 1
        `,
        [userId],
      );

    return result.rows[0] ?? null;
  }

  async upsertUserPreferences(
    preference: UserPreferenceRecord,
  ): Promise<UserPreferenceRecord | null> {
    return this.databaseService.withTransaction(
      async (client) => {
        const customer = await client.query<{
          id: number;
        }>(
          `
            SELECT u.id
            FROM public.users u
            INNER JOIN public.roles r
              ON r.id = u.role_id
            WHERE u.id = $1
              AND u.is_active = TRUE
              AND r.code = 'CUSTOMER'
            FOR NO KEY UPDATE OF u
          `,
          [preference.userId],
        );

        if (!customer.rows[0]) {
          return null;
        }

        const current = await client.query<{
          travel_style: string | null;
        }>(
          `
            SELECT travel_style
            FROM public.user_preferences
            WHERE user_id = $1
            FOR UPDATE
          `,
          [preference.userId],
        );

        const currentStyle =
          current.rows[0]?.travel_style ?? null;

        if (
          preference.travelStyle !== null &&
          preference.travelStyle !== currentStyle
        ) {
          await requireActiveTravelStyle(
            client,
            preference.travelStyle,
          );
        }

        const result =
          await client.query<UserPreferenceRecord>(
            `
              INSERT INTO public.user_preferences (
                user_id,
                preferred_category_id,
                preferred_destination_id,
                budget_min,
                budget_max,
                preferred_duration_days,
                travel_style,
                travel_with
              )
              SELECT
                $1, $2, $3, $4,
                $5, $6, $7, $8
              FROM public.users u
              INNER JOIN public.roles r
                ON r.id = u.role_id
              WHERE u.id = $1
                AND u.is_active = TRUE
                AND r.code = 'CUSTOMER'
              ON CONFLICT (user_id) DO UPDATE SET
                preferred_category_id =
                  EXCLUDED.preferred_category_id,
                preferred_destination_id =
                  EXCLUDED.preferred_destination_id,
                budget_min = EXCLUDED.budget_min,
                budget_max = EXCLUDED.budget_max,
                preferred_duration_days =
                  EXCLUDED.preferred_duration_days,
                travel_style = EXCLUDED.travel_style,
                travel_with = EXCLUDED.travel_with
              RETURNING
                user_id AS "userId",
                preferred_category_id
                  AS "preferredCategoryId",
                preferred_destination_id
                  AS "preferredDestinationId",
                budget_min AS "budgetMin",
                budget_max AS "budgetMax",
                preferred_duration_days
                  AS "preferredDurationDays",
                travel_style AS "travelStyle",
                travel_with AS "travelWith"
            `,
            [
              preference.userId,
              preference.preferredCategoryId,
              preference.preferredDestinationId,
              preference.budgetMin,
              preference.budgetMax,
              preference.preferredDurationDays,
              preference.travelStyle,
              preference.travelWith,
            ],
          );

        return result.rows[0] ?? null;
      },
    );
  }

  async areActiveReferences(
    categoryId: number | null,
    destinationId: number | null,
  ): Promise<boolean> {
    const result = await this.databaseService.query<{ valid: boolean }>(
      `SELECT
        ($1::int IS NULL OR EXISTS (
          SELECT 1 FROM public.tour_categories WHERE id = $1 AND is_active = TRUE
        )) AND
        ($2::int IS NULL OR EXISTS (
          SELECT 1 FROM public.destinations WHERE id = $2 AND status = 'ACTIVE'
        )) AS valid`,
      [categoryId, destinationId],
    );
    return result.rows[0]?.valid === true;
  }

  async getCompletedTourHistory(
    userId: number,
  ): Promise<CompletedTourHistoryRecord[]> {
    const result =
      await this.databaseService.query<CompletedTourHistoryRecord>(
        `
        SELECT
            b.id AS "bookingId",
            b.status AS "bookingStatus",
            t.id AS "tourId",
            t.destination_id AS "destinationId",
            t.category_id AS "categoryId",
            t.duration_days AS "durationDays",
            t.travel_style AS "travelStyle",
            COALESCE(b.completed_at, b.confirmed_at) AS "completedAt",
            r.rating AS "reviewRating"
        FROM public.bookings b

        INNER JOIN public.tour_departures td
            ON td.id = b.tour_departure_id

        INNER JOIN public.tours t
            ON t.id = td.tour_id

        LEFT JOIN public.reviews r
            ON r.booking_id = b.id

        WHERE b.user_id = $1
          AND b.status IN ('CONFIRMED', 'COMPLETED')
          AND EXISTS (
            SELECT 1 FROM public.payments p
            WHERE p.booking_id = b.id AND p.status = 'SUCCESS'
          )

        ORDER BY
            b.completed_at DESC,
            b.id DESC
        `,
        [userId],
      );

    return result.rows;
  }

  async getFavoriteTours(
    userId: number,
  ): Promise<FavoriteRecord[]> {
    const result =
      await this.databaseService.query<FavoriteRecord>(
        `
        SELECT
            tour_id AS "tourId",
            created_at AS "createdAt"
        FROM public.favorites
        WHERE user_id = $1
        ORDER BY created_at DESC
        `,
        [userId],
      );

    return result.rows;
  }

  async getBehaviorSignals(
    userId: number,
  ): Promise<BehaviorSignalRecord[]> {
    const result =
      await this.databaseService.query<BehaviorSignalRecord>(
        `
        SELECT
            tour_id AS "tourId",
            action_type AS "actionType",
            duration_seconds AS "durationSeconds",
            created_at AS "createdAt"
        FROM public.behavior_logs
        WHERE user_id = $1
        ORDER BY created_at DESC
        `,
        [userId],
      );

    return result.rows;
  }

  async getCandidateTours(): Promise<CandidateTourRecord[]> {
    const result =
      await this.databaseService.query<CandidateTourRecord>(
        `
        SELECT
            t.id AS "tourId",
            t.company_id AS "companyId",

            c.name AS "companyName",
            c.slug AS "companySlug",

            t.destination_id AS "destinationId",
            d.name AS "destinationName",

            t.category_id AS "categoryId",
            tc.code AS "categoryCode",

            t.title,
            t.slug,
            t.description,
            (
              SELECT string_agg(
                concat_ws(' ', itinerary.title, itinerary.description),
                ' ' ORDER BY itinerary.day_number
              )
              FROM public.tour_itineraries itinerary
              WHERE itinerary.tour_id = t.id
            ) AS "itineraryText",
            NULL::text AS "servicesText",

            t.duration_days AS "durationDays",
            t.travel_style AS "travelStyle",
            t.status,
            MIN(td.price_per_person) AS "minPrice",
            (
              SELECT ti.image_url FROM public.tour_images ti
              WHERE ti.tour_id = t.id
              ORDER BY ti.is_primary DESC, ti.sort_order ASC, ti.id ASC
              LIMIT 1
            ) AS "primaryImageUrl",
            (
              SELECT COUNT(*)::int FROM public.bookings popularity_booking
              INNER JOIN public.tour_departures popularity_departure
                ON popularity_departure.id = popularity_booking.tour_departure_id
              WHERE popularity_departure.tour_id = t.id
                AND popularity_booking.status IN ('CONFIRMED', 'COMPLETED')
            ) AS "popularityCount"

        FROM public.tours t

        INNER JOIN public.companies c
            ON c.id = t.company_id

        INNER JOIN public.destinations d
            ON d.id = t.destination_id

        INNER JOIN public.tour_categories tc
            ON tc.id = t.category_id

        INNER JOIN public.tour_departures td
            ON td.tour_id = t.id

        WHERE c.status = 'ACTIVE'
          AND t.status = 'PUBLISHED'
          AND td.status = 'SCHEDULED'
          AND td.departure_date > NOW()
          AND td.capacity > COALESCE((
            SELECT SUM(active_booking.guest_count)
            FROM public.bookings active_booking
            WHERE active_booking.tour_departure_id = td.id
              AND active_booking.status IN ('PENDING', 'CONFIRMED')
          ), 0)

        GROUP BY
            t.id,
            t.company_id,
            c.name,
            c.slug,
            t.destination_id,
            d.name,
            t.category_id,
            tc.code,
            t.title,
            t.slug,
            t.description,
            t.duration_days,
            t.travel_style,
            t.status

        ORDER BY t.id ASC
        `,
      );

    if (result.rows.length === 0) return result.rows;

    try {
      const serviceResult = await this.databaseService.query<{
        tourId: number;
        servicesText: string | null;
      }>(
        `SELECT
           service.tour_id AS "tourId",
           string_agg(
             concat_ws(' ', service.name, service.description, service.category,
               CASE WHEN service.is_included THEN 'included' ELSE 'excluded' END),
             ' ' ORDER BY service.display_order
           ) AS "servicesText"
         FROM public.tour_services service
         WHERE service.tour_id = ANY($1::int[])
         GROUP BY service.tour_id`,
        [result.rows.map((item) => item.tourId)],
      );
      const servicesByTour = new Map(
        serviceResult.rows.map((item) => [item.tourId, item.servicesText]),
      );
      for (const candidate of result.rows) {
        candidate.servicesText = servicesByTour.get(candidate.tourId) ?? null;
      }
    } catch (error) {
      if ((error as { code?: string }).code !== '42P01') throw error;
    }

    return result.rows;
  }

  async getTourEmbeddingCache(
    tourId: number,
    model: string,
    contentHash: string,
  ): Promise<number[] | null> {
    try {
      const result = await this.databaseService.query<TourEmbeddingCacheRecord>(
        `SELECT embedding
         FROM public.tour_embedding_cache
         WHERE tour_id = $1 AND model = $2 AND content_hash = $3
         LIMIT 1`,
        [tourId, model, contentHash],
      );
      return result.rows[0]?.embedding ?? null;
    } catch (error) {
      if ((error as { code?: string }).code === '42P01') return null;
      throw error;
    }
  }

  async upsertTourEmbeddingCache(
    tourId: number,
    model: string,
    contentHash: string,
    embedding: number[],
  ): Promise<void> {
    try {
      await this.databaseService.query(
        `INSERT INTO public.tour_embedding_cache (
           tour_id, model, content_hash, dimensions, embedding
         ) VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (tour_id, model) DO UPDATE SET
           content_hash = EXCLUDED.content_hash,
           dimensions = EXCLUDED.dimensions,
           embedding = EXCLUDED.embedding,
           updated_at = NOW()`,
        [tourId, model, contentHash, embedding.length, JSON.stringify(embedding)],
      );
    } catch (error) {
      if ((error as { code?: string }).code === '42P01') return;
      throw error;
    }
  }

  async createRecommendationRunWithItems(
    run: CreateRecommendationRunData,
    items: CreateRecommendationItemData[],
  ): Promise<number> {
    return this.databaseService.withTransaction(
      async (client: PoolClient) => {
        const runResult = await client.query<{ id: number }>(
          `
          INSERT INTO public.recommendation_runs (
            user_id,
            algorithm_code,
            algorithm_version,
            context
          )
          VALUES ($1, $2, $3, $4::jsonb)
          RETURNING id
          `,
          [
            run.userId,
            run.algorithmCode,
            run.algorithmVersion,
            JSON.stringify(run.context),
          ],
        );

        const runRow = runResult.rows[0];

        if (!runRow) {
          throw new Error(
            'Failed to create recommendation run.',
          );
        }

        for (const item of items) {
          await client.query(
            `
            INSERT INTO public.recommendation_items (
              recommendation_run_id,
              tour_id,
              rank_position,
              score,
              reason
            )
            VALUES ($1, $2, $3, $4, $5)
            `,
            [
              runRow.id,
              item.tourId,
              item.rankPosition,
              item.score,
              item.reason,
            ],
          );
        }

        return runRow.id;
      },
    );
  }
}
