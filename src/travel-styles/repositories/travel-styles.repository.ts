
import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';

export interface TravelStyleRecord {
  code: string;
  name: string;
  description: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTravelStyleData {
  code: string;
  name: string;
  description: string | null;
  isActive: boolean;
}

export interface UpdateTravelStyleData {
  name?: string;
  description?: string | null;
  isActive?: boolean;
}

const TRAVEL_STYLE_COLUMNS = `
  code,
  name,
  description,
  is_active AS "isActive",
  created_at AS "createdAt",
  updated_at AS "updatedAt"
`;

@Injectable()
export class TravelStylesRepository {
  constructor(
    private readonly databaseService: DatabaseService,
  ) {}

  async findAllActive(): Promise<TravelStyleRecord[]> {
    const result =
      await this.databaseService.query<TravelStyleRecord>(`
        SELECT ${TRAVEL_STYLE_COLUMNS}
        FROM public.travel_styles
        WHERE is_active = TRUE
        ORDER BY name ASC, code ASC
      `);

    return result.rows;
  }

  async findAll(): Promise<TravelStyleRecord[]> {
    const result =
      await this.databaseService.query<TravelStyleRecord>(`
        SELECT ${TRAVEL_STYLE_COLUMNS}
        FROM public.travel_styles
        ORDER BY name ASC, code ASC
      `);

    return result.rows;
  }

  async findByCode(
    code: string,
  ): Promise<TravelStyleRecord | null> {
    const result =
      await this.databaseService.query<TravelStyleRecord>(
        `
          SELECT ${TRAVEL_STYLE_COLUMNS}
          FROM public.travel_styles
          WHERE code = $1
        `,
        [code],
      );

    return result.rows[0] ?? null;
  }

  async create(
    data: CreateTravelStyleData,
  ): Promise<TravelStyleRecord> {
    const result =
      await this.databaseService.query<TravelStyleRecord>(
        `
          INSERT INTO public.travel_styles (
            code,
            name,
            description,
            is_active
          )
          VALUES ($1, $2, $3, $4)
          RETURNING ${TRAVEL_STYLE_COLUMNS}
        `,
        [
          data.code,
          data.name,
          data.description,
          data.isActive,
        ],
      );

    const travelStyle = result.rows[0];

    if (!travelStyle) {
      throw new Error(
        'Travel style creation returned no record.',
      );
    }

    return travelStyle;
  }

  async update(
    code: string,
    data: UpdateTravelStyleData,
  ): Promise<TravelStyleRecord | null> {
    const result =
      await this.databaseService.query<TravelStyleRecord>(
        `
          UPDATE public.travel_styles
          SET
            name = COALESCE($2, name),
            description = CASE
              WHEN $3::boolean THEN $4::text
              ELSE description
            END,
            is_active = COALESCE($5, is_active)
          WHERE code = $1
          RETURNING ${TRAVEL_STYLE_COLUMNS}
        `,
        [
          code,
          data.name ?? null,
          data.description !== undefined,
          data.description ?? null,
          data.isActive ?? null,
        ],
      );

    return result.rows[0] ?? null;
  }

  async deleteUnused(
    code: string,
  ): Promise<boolean> {
    const result =
      await this.databaseService.query(
        `
          DELETE FROM public.travel_styles
          WHERE code = $1
          RETURNING code
        `,
        [code],
      );

    return result.rows.length > 0;
  }
}
