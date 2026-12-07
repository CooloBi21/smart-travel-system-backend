
import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';

import { DatabaseService } from '../../database/database.service';

export type DepartureStatus =
  | 'SCHEDULED'
  | 'CLOSED'
  | 'CANCELLED'
  | 'COMPLETED';

export interface DepartureRecord {
  id: number;
  tourId: number;
  departureDate: string;
  pricePerPerson: number;
  capacity: number;
  status: DepartureStatus;
  createdAt: string;
  updatedAt: string;
  hasBookings?: boolean;
  reservedSlots?: number;
  availableSlots?: number;
  endDate?: string;
  canComplete?: boolean;
}

export interface CreateDepartureInput {
  tourId: number;
  departureDate: string;
  pricePerPerson: number;
  capacity: number;
}

export interface UpdateDepartureInput {
  departureDate?: string;
  pricePerPerson?: number;
  capacity?: number;
}

export interface UpdateDepartureWithCapacityResult {
  departure: DepartureRecord | null;
  reservedSlots: number;
  capacityExceeded: boolean;
  dateChangeBlocked: boolean;
  terminalStatus: DepartureStatus | null;
}

@Injectable()
export class DeparturesRepository {
  constructor(
    private readonly databaseService: DatabaseService,
  ) {}

  async findAllByTourId(
    tourId: number,
  ): Promise<DepartureRecord[]> {
    const result =
      await this.databaseService.query<DepartureRow>(
        `
          SELECT
            id,
            tour_id,
            departure_date,
            price_per_person,
            capacity,
            status,
            created_at,
            updated_at,
            EXISTS (
              SELECT 1 FROM public.bookings b
              WHERE b.tour_departure_id = tour_departures.id
            ) AS has_bookings,
            COALESCE((
              SELECT SUM(b.guest_count)
              FROM public.bookings b
              WHERE b.tour_departure_id = tour_departures.id
                AND b.status IN ('PENDING', 'CONFIRMED')
            ), 0)::INTEGER AS reserved_slots,
            TO_CHAR(departure_date + (
              SELECT t.duration_days FROM public.tours t
              WHERE t.id = tour_departures.tour_id
            ) - 1, 'YYYY-MM-DD') AS end_date,
            (
              departure_date + (
                SELECT t.duration_days FROM public.tours t
                WHERE t.id = tour_departures.tour_id
              ) - 1 <
              (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
            ) AS can_complete
          FROM public.tour_departures
          WHERE tour_id = $1
          ORDER BY departure_date ASC, id ASC
        `,
        [tourId],
      );

    return result.rows.map((row) => ({
      ...this.mapDeparture(row),
      availableSlots: Math.max(0, row.capacity - (row.reserved_slots ?? 0)),
      ...(row.end_date ? { endDate: row.end_date } : {}),
    }));
  }

  async findBookableByTourId(
    tourId: number,
  ): Promise<DepartureRecord[]> {
    const result =
      await this.databaseService.query<DepartureRow>(
        `
          SELECT
            id,
            tour_id,
            departure_date,
            price_per_person,
            capacity,
            status,
            created_at,
            updated_at,
            COALESCE((
              SELECT SUM(b.guest_count)
              FROM public.bookings b
              WHERE b.tour_departure_id = tour_departures.id
                AND b.status IN ('PENDING', 'CONFIRMED')
            ), 0)::INTEGER AS reserved_slots
          FROM public.tour_departures
          WHERE tour_id = $1
            AND status = 'SCHEDULED'
            AND departure_date >
              (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
            AND capacity > COALESCE((
              SELECT SUM(b.guest_count)
              FROM public.bookings b
              WHERE b.tour_departure_id = tour_departures.id
                AND b.status IN ('PENDING', 'CONFIRMED')
            ), 0)
          ORDER BY departure_date ASC, id ASC
        `,
        [tourId],
      );

    return result.rows.map((row) => ({
      ...this.mapDeparture(row),
      availableSlots: Math.max(0, row.capacity - (row.reserved_slots ?? 0)),
    }));
  }

  async findBookableByTourIds(
    tourIds: number[],
  ): Promise<DepartureRecord[]> {
    const validTourIds = [
      ...new Set(
        tourIds.filter(
          (id) => Number.isInteger(id) && id > 0,
        ),
      ),
    ];

    if (validTourIds.length === 0) {
      return [];
    }

    const result =
      await this.databaseService.query<DepartureRow>(
        `
          SELECT
            id,
            tour_id,
            departure_date,
            price_per_person,
            capacity,
            status,
            created_at,
            updated_at,
            COALESCE((
              SELECT SUM(b.guest_count)
              FROM public.bookings b
              WHERE b.tour_departure_id = tour_departures.id
                AND b.status IN ('PENDING', 'CONFIRMED')
            ), 0)::INTEGER AS reserved_slots
          FROM public.tour_departures
          WHERE tour_id = ANY($1::INTEGER[])
            AND status = 'SCHEDULED'
            AND departure_date >
              (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
            AND capacity > COALESCE((
              SELECT SUM(b.guest_count)
              FROM public.bookings b
              WHERE b.tour_departure_id = tour_departures.id
                AND b.status IN ('PENDING', 'CONFIRMED')
            ), 0)
          ORDER BY tour_id ASC, departure_date ASC, id ASC
        `,
        [validTourIds],
      );

    return result.rows.map((row) => this.mapDeparture(row));
  }

  async findByIdAndTourId(
    departureId: number,
    tourId: number,
  ): Promise<DepartureRecord | null> {
    const result =
      await this.databaseService.query<DepartureRow>(
        `
          SELECT
            id,
            tour_id,
            departure_date,
            price_per_person,
            capacity,
            status,
            created_at,
            updated_at
          FROM public.tour_departures
          WHERE id = $1
            AND tour_id = $2
          LIMIT 1
        `,
        [departureId, tourId],
      );

    const row = result.rows[0];

    return row ? this.mapDeparture(row) : null;
  }

  async findByTourAndDate(
    tourId: number,
    departureDate: string,
  ): Promise<DepartureRecord | null> {
    const result =
      await this.databaseService.query<DepartureRow>(
        `
          SELECT
            id,
            tour_id,
            departure_date,
            price_per_person,
            capacity,
            status,
            created_at,
            updated_at
          FROM public.tour_departures
          WHERE tour_id = $1
            AND departure_date = $2
          LIMIT 1
        `,
        [tourId, departureDate],
      );

    const row = result.rows[0];

    return row ? this.mapDeparture(row) : null;
  }

  async create(
    input: CreateDepartureInput,
  ): Promise<DepartureRecord> {
    const result =
      await this.databaseService.query<DepartureRow>(
        `
          INSERT INTO public.tour_departures (
            tour_id,
            departure_date,
            price_per_person,
            capacity
          )
          VALUES ($1, $2, $3, $4)
          RETURNING
            id,
            tour_id,
            departure_date,
            price_per_person,
            capacity,
            status,
            created_at,
            updated_at
        `,
        [
          input.tourId,
          input.departureDate,
          input.pricePerPerson,
          input.capacity,
        ],
      );

    const row = result.rows[0];

    if (!row) {
      throw new Error(
        'Departure creation returned no data.',
      );
    }

    return this.mapDeparture(row);
  }

  async update(
    departureId: number,
    tourId: number,
    input: UpdateDepartureInput,
  ): Promise<DepartureRecord | null> {
    const fields: string[] = [];
    const params: unknown[] = [];

    if (input.departureDate !== undefined) {
      fields.push(`departure_date = $${params.length + 1}`);
      params.push(input.departureDate);
    }

    if (input.pricePerPerson !== undefined) {
      fields.push(
        `price_per_person = $${params.length + 1}`,
      );
      params.push(input.pricePerPerson);
    }

    if (input.capacity !== undefined) {
      fields.push(`capacity = $${params.length + 1}`);
      params.push(input.capacity);
    }

    if (fields.length === 0) {
      return this.findByIdAndTourId(
        departureId,
        tourId,
      );
    }

    params.push(departureId);
    params.push(tourId);

    const departureIdParam = params.length - 1;
    const tourIdParam = params.length;

    const result =
      await this.databaseService.query<DepartureRow>(
        `
          UPDATE public.tour_departures
          SET
            ${fields.join(', ')}
          WHERE id = $${departureIdParam}
            AND tour_id = $${tourIdParam}
          RETURNING
            id,
            tour_id,
            departure_date,
            price_per_person,
            capacity,
            status,
            created_at,
            updated_at
        `,
        params,
      );

    const row = result.rows[0];

    return row ? this.mapDeparture(row) : null;
  }

  async updateWithCapacityCheck(
    departureId: number,
    tourId: number,
    input: UpdateDepartureInput,
  ): Promise<UpdateDepartureWithCapacityResult> {
    return this.databaseService.withTransaction(
      async (client: PoolClient) => {
        const departureResult =
          await client.query<DepartureRow>(
            `
              SELECT
                id,
                tour_id,
                departure_date,
                price_per_person,
                capacity,
                status,
                created_at,
                updated_at
              FROM public.tour_departures
              WHERE id = $1
                AND tour_id = $2
              FOR UPDATE
            `,
            [departureId, tourId],
          );

        const lockedDeparture =
          departureResult.rows[0];

        if (!lockedDeparture) {
          return {
            departure: null,
            reservedSlots: 0,
            capacityExceeded: false,
            dateChangeBlocked: false,
            terminalStatus: null,
          };
        }

        const bookingStateResult =
          await client.query<{
            reserved_slots: number;
            has_bookings: boolean;
          }>(
            `
              SELECT
                EXISTS (
                  SELECT 1 FROM public.bookings
                  WHERE tour_departure_id = $1
                ) AS has_bookings,
                COALESCE(
                SUM(guest_count)
                FILTER (
                  WHERE status IN ('PENDING', 'CONFIRMED')
                ),
                0
              )::INTEGER AS reserved_slots
              FROM public.bookings
              WHERE tour_departure_id = $1
            `,
            [departureId],
          );

        const reservedSlots =
          bookingStateResult.rows[0]?.reserved_slots ?? 0;
        const hasBookings =
          bookingStateResult.rows[0]?.has_bookings ?? false;

        if (
          lockedDeparture.status === 'CANCELLED' ||
          lockedDeparture.status === 'COMPLETED'
        ) {
          return {
            departure: this.mapDeparture(lockedDeparture),
            reservedSlots,
            capacityExceeded: false,
            dateChangeBlocked: false,
            terminalStatus: lockedDeparture.status,
          };
        }

        if (
          input.departureDate !== undefined &&
          input.departureDate !== lockedDeparture.departure_date &&
          hasBookings
        ) {
          return {
            departure: this.mapDeparture(lockedDeparture),
            reservedSlots,
            capacityExceeded: false,
            dateChangeBlocked: true,
            terminalStatus: null,
          };
        }

        if (
          input.capacity !== undefined &&
          input.capacity < reservedSlots
        ) {
          return {
            departure: this.mapDeparture(lockedDeparture),
            reservedSlots,
            capacityExceeded: true,
            dateChangeBlocked: false,
            terminalStatus: null,
          };
        }

        const fields: string[] = [];
        const params: unknown[] = [];

        if (input.departureDate !== undefined) {
          fields.push(`departure_date = $${params.length + 1}`);
          params.push(input.departureDate);
        }

        if (input.pricePerPerson !== undefined) {
          fields.push(
            `price_per_person = $${params.length + 1}`,
          );
          params.push(input.pricePerPerson);
        }

        if (input.capacity !== undefined) {
          fields.push(`capacity = $${params.length + 1}`);
          params.push(input.capacity);
        }

        if (fields.length === 0) {
          return {
            departure: this.mapDeparture(lockedDeparture),
            reservedSlots,
            capacityExceeded: false,
            dateChangeBlocked: false,
            terminalStatus: null,
          };
        }

        params.push(departureId);
        params.push(tourId);

        const departureIdParam = params.length - 1;
        const tourIdParam = params.length;

        const updatedResult =
          await client.query<DepartureRow>(
            `
              UPDATE public.tour_departures
              SET
                ${fields.join(', ')}
              WHERE id = $${departureIdParam}
                AND tour_id = $${tourIdParam}
                AND status = '${lockedDeparture.status}'
                ${
                  input.departureDate !== undefined &&
                  input.departureDate !== lockedDeparture.departure_date
                    ? `AND NOT EXISTS (
                        SELECT 1 FROM public.bookings b
                        WHERE b.tour_departure_id = tour_departures.id
                      )`
                    : ''
                }
              RETURNING
                id,
                tour_id,
                departure_date,
                price_per_person,
                capacity,
                status,
                created_at,
                updated_at
            `,
            params,
          );

        const updatedDeparture =
          updatedResult.rows[0];

        return {
          departure: updatedDeparture
            ? this.mapDeparture(updatedDeparture)
            : null,
          reservedSlots,
          capacityExceeded: false,
          dateChangeBlocked: false,
          terminalStatus: null,
        };
      },
    );
  }

  async getReservedSlots(
    departureId: number,
  ): Promise<number> {
    const result =
      await this.databaseService.query<{
        reserved_slots: number;
      }>(
        `
          SELECT COALESCE(
            SUM(guest_count)
            FILTER (
              WHERE status IN ('PENDING', 'CONFIRMED')
            ),
            0
          )::INTEGER AS reserved_slots
          FROM public.bookings
          WHERE tour_departure_id = $1
        `,
        [departureId],
      );

    return result.rows[0]?.reserved_slots ?? 0;
  }

  async updateStatus(
    departureId: number,
    tourId: number,
    status: DepartureStatus,
    expectedStatus: DepartureStatus,
  ): Promise<DepartureRecord | null> {
    return this.databaseService.withTransaction(async (client) => {
      const lockedResult = await client.query<DepartureRow>(
        `
          SELECT
            td.id,
            td.tour_id,
            td.departure_date,
            td.price_per_person,
            td.capacity,
            td.status,
            td.created_at,
            td.updated_at
          FROM public.tours t
          INNER JOIN public.tour_departures td
            ON td.tour_id = t.id
          WHERE td.id = $1
            AND td.tour_id = $2
          FOR UPDATE OF t, td
        `,
        [departureId, tourId],
      );

      if (lockedResult.rows[0]?.status !== expectedStatus) {
        return null;
      }

      const result = await client.query<DepartureRow>(
        `
          UPDATE public.tour_departures
          SET
            status = $1
          WHERE id = $2
            AND tour_id = $3
            AND status = $4
            AND (
              $1 <> 'CANCELLED'
              OR NOT EXISTS (
                SELECT 1 FROM public.bookings b
                WHERE b.tour_departure_id = tour_departures.id
              )
            )
            AND (
              $1 <> 'COMPLETED'
              OR EXISTS (
                SELECT 1 FROM public.tours t
                WHERE t.id = tour_departures.tour_id
                  AND tour_departures.departure_date + t.duration_days - 1 <
                    (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
              )
            )
          RETURNING
            id,
            tour_id,
            departure_date,
            price_per_person,
            capacity,
            status,
            created_at,
            updated_at
        `,
        [status, departureId, tourId, expectedStatus],
      );

      const row = result.rows[0];

      return row ? this.mapDeparture(row) : null;
    });
  }

  async delete(
    departureId: number,
    tourId: number,
  ): Promise<boolean> {
    const result =
      await this.databaseService.query(
        `
          DELETE FROM public.tour_departures
          WHERE id = $1
            AND tour_id = $2
            AND NOT EXISTS (
              SELECT 1
              FROM public.bookings b
              WHERE b.tour_departure_id = tour_departures.id
            )
        `,
        [departureId, tourId],
      );

    return result.rowCount === 1;
  }

  async hasBookings(
    departureId: number,
    tourId: number,
  ): Promise<boolean> {
    const result = await this.databaseService.query<{
      has_bookings: boolean;
    }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM public.bookings b
          INNER JOIN public.tour_departures td
            ON td.id = b.tour_departure_id
          WHERE td.id = $1
            AND td.tour_id = $2
        ) AS has_bookings
      `,
      [departureId, tourId],
    );

    return result.rows[0]?.has_bookings ?? false;
  }

  async canComplete(
    departureId: number,
    tourId: number,
  ): Promise<boolean> {
    const result = await this.databaseService.query<{
      can_complete: boolean;
    }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM public.tour_departures td
          INNER JOIN public.tours t ON t.id = td.tour_id
          WHERE td.id = $1
            AND td.tour_id = $2
            AND td.departure_date + t.duration_days - 1 <
              (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
        ) AS can_complete
      `,
      [departureId, tourId],
    );

    return result.rows[0]?.can_complete ?? false;
  }

  private mapDeparture(
    row: DepartureRow,
  ): DepartureRecord {
    return {
      id: row.id,
      tourId: row.tour_id,
      departureDate: row.departure_date,
      pricePerPerson: Number(row.price_per_person),
      capacity: row.capacity,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.has_bookings !== undefined
        ? { hasBookings: row.has_bookings }
        : {}),
      ...(row.reserved_slots !== undefined
        ? { reservedSlots: row.reserved_slots }
        : {}),
      ...(row.can_complete !== undefined
        ? { canComplete: row.can_complete }
        : {}),
    };
  }
}

interface DepartureRow {
  id: number;
  tour_id: number;
  departure_date: string;
  price_per_person: string | number;
  capacity: number;
  status: DepartureStatus;
  created_at: string;
  updated_at: string;
  has_bookings?: boolean;
  reserved_slots?: number;
  can_complete?: boolean;
  end_date?: string;
}
