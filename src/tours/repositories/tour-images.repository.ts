import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { TourStatus } from './tours.repository';

export interface TourImageInput {
  imageUrl: string;
  altText: string | null;
  isPrimary: boolean;
  sortOrder: number;
}

export interface TourImageRecord extends TourImageInput {
  id: number;
  tourId: number;
}

type ReplaceImagesResult =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'ARCHIVED' }
  | { outcome: 'WRITE_CONFLICT' }
  | { outcome: 'SUCCESS'; images: TourImageRecord[] };

@Injectable()
export class TourImagesRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async findPublicByTourSlugs(companySlug: string, tourSlug: string) {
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

  async findByTourAndCompany(tourId: number, companyId: number) {
    const tour = await this.databaseService.query<{
      id: number;
      status: TourStatus;
    }>(
      `
        SELECT id, status
        FROM public.tours
        WHERE id = $1 AND company_id = $2
        LIMIT 1
      `,
      [tourId, companyId],
    );
    if (!tour.rows[0]) return null;
    return {
      status: tour.rows[0].status,
      images: await this.findByTourId(tourId),
    };
  }

  async replaceByTourAndCompany(
    tourId: number,
    companyId: number,
    images: TourImageInput[],
  ): Promise<ReplaceImagesResult> {
    return this.databaseService.withTransaction(async (client) => {
      const tour = await client.query<{ id: number; status: TourStatus }>(
        `
          SELECT id, status
          FROM public.tours
          WHERE id = $1 AND company_id = $2
          FOR UPDATE
        `,
        [tourId, companyId],
      );
      if (!tour.rows[0]) return { outcome: 'NOT_FOUND' };
      if (tour.rows[0].status === 'ARCHIVED') return { outcome: 'ARCHIVED' };

      await client.query(
        `
          DELETE FROM public.tour_images ti
          USING public.tours t
          WHERE ti.tour_id = t.id
            AND t.id = $1
            AND t.company_id = $2
            AND t.status <> 'ARCHIVED'
        `,
        [tourId, companyId],
      );

      for (const image of images) {
        const inserted = await client.query(
          `
            INSERT INTO public.tour_images (
              tour_id, image_url, alt_text, is_primary, sort_order
            )
            SELECT t.id, $3, $4, $5, $6
            FROM public.tours t
            WHERE t.id = $1
              AND t.company_id = $2
              AND t.status <> 'ARCHIVED'
            RETURNING id
          `,
          [
            tourId,
            companyId,
            image.imageUrl,
            image.altText,
            image.isPrimary,
            image.sortOrder,
          ],
        );
        if (!inserted.rows[0]) return { outcome: 'WRITE_CONFLICT' };
      }

      return {
        outcome: 'SUCCESS',
        images: await this.findByTourId(tourId, client),
      };
    });
  }

  private async findByTourId(
    tourId: number,
    executor: Pick<DatabaseService, 'query'> = this.databaseService,
  ): Promise<TourImageRecord[]> {
    const result = await executor.query<{
      id: number;
      tour_id: number;
      image_url: string;
      alt_text: string | null;
      is_primary: boolean;
      sort_order: number;
    }>(
      `
        SELECT id, tour_id, image_url, alt_text, is_primary, sort_order
        FROM public.tour_images
        WHERE tour_id = $1
        ORDER BY is_primary DESC, sort_order ASC, id ASC
      `,
      [tourId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      tourId: row.tour_id,
      imageUrl: row.image_url,
      altText: row.alt_text,
      isPrimary: row.is_primary,
      sortOrder: row.sort_order,
    }));
  }
}
