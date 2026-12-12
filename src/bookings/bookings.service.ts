import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { RealtimeService } from '../realtime/realtime.service';
import {
  BookingRecord,
  BookingStatus,
  BookingsRepository,
  CompanyBookingRecord,
} from './repositories/bookings.repository';
import { CreateBookingDto } from './dto/create-booking.dto';
import {
  PaymentRecord,
  PaymentsRepository,
} from '../payments/repositories/payments.repository';

interface DepartureForBooking {
  id: number;
  tourId: number;
  departureDate: string;
  tourTitle: string;
  companyName: string;
  durationDays: number;
  pricePerPerson: number;
  capacity: number;
  tourStatus: 'DRAFT' | 'PUBLISHED' | 'PAUSED' | 'ARCHIVED';
  status:
    | 'SCHEDULED'
    | 'CLOSED'
    | 'CANCELLED'
    | 'COMPLETED';
}

export interface BookingResult {
  booking: BookingRecord;
  totalAmount: number;
}

export interface BookingView extends BookingRecord {
  totalAmount: number;
  payment?: BookingPaymentView | null;
}

type BookingPaymentView = Pick<
  PaymentRecord,
  'id' | 'status' | 'amount' | 'paymentMethod' | 'paidAt'
>;

export interface BookingDetailView extends BookingView {
  payment: BookingPaymentView | null;
}

type CompanyPaymentView = {
  id: number;
  status: string;
  amount: number;
  paymentMethod: string;
  paidAt: Date | null;
};

export interface CompanyBookingView
  extends Omit<
    CompanyBookingRecord,
    | 'paymentId'
    | 'paymentStatus'
    | 'paymentAmount'
    | 'paymentMethod'
    | 'paymentPaidAt'
  > {
  totalAmount: number;
  payment: CompanyPaymentView | null;
}

const BOOKING_STATUS_TRANSITIONS: Record<
  BookingStatus,
  readonly BookingStatus[]
> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['COMPLETED'],
  CANCELLED: [],
  COMPLETED: [],
};

@Injectable()
export class BookingsService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly bookingsRepository: BookingsRepository,
    private readonly realtimeService: RealtimeService,
    private readonly paymentsRepository: PaymentsRepository,
  ) {}

  async createBooking(
    userId: number,
    dto: CreateBookingDto,
  ): Promise<BookingResult> {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException(
        'Authenticated user is invalid.',
      );
    }

    const result =
      await this.databaseService.withTransaction(
        async (client: PoolClient) => {
          const departure =
            await this.findDepartureForBooking(
              client,
              dto.tourDepartureId,
            );

          if (!departure) {
            throw new NotFoundException(
              'Tour departure not found.',
            );
          }

          if (departure.status !== 'SCHEDULED') {
            throw new ConflictException(
              'Tour departure is not available for booking while status is ' +
                departure.status +
                '.',
            );
          }

          if (departure.tourStatus !== 'PUBLISHED') {
            throw new ConflictException(
              'Tour is not accepting new bookings while status is ' +
                departure.tourStatus +
                '.',
            );
          }

          // Không cho phép đặt tour khi ngày khởi hành đã qua.
          const departureTime = new Date(
            departure.departureDate,
          ).getTime();

          if (!Number.isFinite(departureTime)) {
            throw new ConflictException(
              'Invalid tour departure date.',
            );
          }

          if (departureTime <= Date.now()) {
            throw new ConflictException(
              'Không thể đặt tour vì ngày khởi hành đã qua.',
            );
          }

          const reservedSlots =
            await this.getReservedSlots(
              client,
              departure.id,
            );

          const availableSlots =
            departure.capacity - reservedSlots;

          if (dto.guestCount > availableSlots) {
            throw new ConflictException(
              `Not enough available seats. Available: ${availableSlots}.`,
            );
          }

          const booking =
            await this.createBookingInTransaction(
              client,
              userId,
              dto,
            );

          const totalAmount =
            booking.guestCount *
            booking.unitPrice;

          return {
            booking,
            totalAmount,
          };
        },
      );

    try {
      await this.databaseService.query(
        `INSERT INTO public.behavior_logs(user_id,tour_id,action_type)
         SELECT $1,tour_id,'BOOKING' FROM public.tour_departures WHERE id=$2`,
        [userId, result.booking.tourDepartureId],
      );
    } catch {
      // Analytics must not prevent a committed booking from succeeding.
    }

    this.realtimeService.emitToUser(
      userId,
      'booking.created',
      {
        bookingId: result.booking.id,
        departureId:
          result.booking.tourDepartureId,
        guestCount: result.booking.guestCount,
        unitPrice: result.booking.unitPrice,
        status: result.booking.status,
        totalAmount: result.totalAmount,
      },
    );

    return result;
  }

  private toBookingView(booking: BookingRecord): BookingView {
    const {
      paymentId,
      paymentAmount,
      paymentMethod,
      paymentPaidAt,
      ...bookingData
    } = booking;
    const hasPayment =
      paymentId !== undefined &&
      paymentId !== null &&
      booking.paymentStatus !== undefined &&
      booking.paymentStatus !== null &&
      paymentAmount !== undefined &&
      paymentAmount !== null &&
      paymentMethod !== undefined &&
      paymentMethod !== null;

    return {
      ...bookingData,
      totalAmount:
        Number(booking.unitPrice) *
        Number(booking.guestCount),
      payment: hasPayment
        ? {
            id: paymentId,
            status: booking.paymentStatus as PaymentRecord['status'],
            amount: Number(paymentAmount),
            paymentMethod:
              paymentMethod as PaymentRecord['paymentMethod'],
            paidAt: paymentPaidAt ?? null,
          }
        : null,
    };
  }

  async getMyBookings(
    userId: number,
  ): Promise<BookingView[]> {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException(
        'Authenticated user is invalid.',
      );
    }

    const bookings =
      await this.bookingsRepository.findByUserId(userId);

    return bookings.map((booking) =>
      this.toBookingView(booking),
    );
  }

  async getMyBookingById(
    userId: number,
    bookingId: number,
  ): Promise<BookingDetailView> {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException(
        'Authenticated user is invalid.',
      );
    }

    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException(
        'Invalid booking ID.',
      );
    }

    const booking =
      await this.bookingsRepository.findById(
        bookingId,
      );

    if (!booking) {
      throw new NotFoundException(
        'Booking not found.',
      );
    }

    if (booking.userId !== userId) {
      throw new NotFoundException(
        'Booking not found.',
      );
    }

    const successfulPayment =
      await this.paymentsRepository.findSuccessfulByBookingId(
        bookingId,
      );
    const latestPayment = successfulPayment
      ? null
      : (
          await this.paymentsRepository.findByBookingId(
            bookingId,
          )
        )[0] ?? null;
    const payment = successfulPayment ?? latestPayment;

    return {
      ...this.toBookingView(booking),
      payment: payment
        ? {
            id: payment.id,
            status: payment.status,
            amount: payment.amount,
            paymentMethod: payment.paymentMethod,
            paidAt: payment.paidAt,
          }
        : null,
    };
  }

  async cancelMyBooking(
    userId: number,
    bookingId: number,
  ): Promise<BookingView> {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new BadRequestException(
        'Authenticated user is invalid.',
      );
    }

    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException('Invalid booking ID.');
    }

    const booking =
      await this.bookingsRepository.findById(bookingId);

    if (!booking || booking.userId !== userId) {
      throw new NotFoundException('Booking not found.');
    }

    if (booking.status !== 'PENDING') {
      throw new ConflictException(
        booking.status === 'CONFIRMED'
          ? 'Confirmed bookings cannot be cancelled until a refund workflow is available.'
          : `Cannot cancel a booking with status ${booking.status}.`,
      );
    }

    if (
      await this.paymentsRepository.findSuccessfulByBookingId(
        bookingId,
      )
    ) {
      throw new ConflictException(
        'A booking with a successful payment cannot be cancelled without a refund workflow.',
      );
    }

    const cancelledBooking =
      await this.bookingsRepository.cancelPendingByUser(
        bookingId,
        userId,
        'PENDING',
      );

    if (!cancelledBooking) {
      const currentBooking =
        await this.bookingsRepository.findById(bookingId);

      if (!currentBooking || currentBooking.userId !== userId) {
        throw new NotFoundException('Booking not found.');
      }

      if (currentBooking.status !== 'PENDING') {
        throw new ConflictException(
          `Booking status changed to ${currentBooking.status} before cancellation could be applied.`,
        );
      }

      throw new ConflictException(
        'A booking with a successful payment cannot be cancelled without a refund workflow.',
      );
    }

    this.realtimeService.emitToUser(
      userId,
      'booking.status.updated',
      {
        bookingId: cancelledBooking.id,
        status: cancelledBooking.status,
      },
    );

    return this.toBookingView(cancelledBooking);
  }

  private toCompanyBookingView(
    booking: CompanyBookingRecord,
  ): CompanyBookingView {
    const {
      paymentId,
      paymentStatus,
      paymentAmount,
      paymentMethod,
      paymentPaidAt,
      ...bookingData
    } = booking;
    const unitPrice = Number(booking.unitPrice);
    const guestCount = Number(booking.guestCount);
    const hasPayment =
      paymentId !== null &&
      paymentStatus !== null &&
      paymentAmount !== null &&
      paymentMethod !== null;

    return {
      ...bookingData,
      unitPrice,
      durationDays: Number(booking.durationDays),
      departurePrice: Number(booking.departurePrice),
      totalAmount: unitPrice * guestCount,
      payment: hasPayment
        ? {
            id: paymentId,
            status: paymentStatus,
            amount: Number(paymentAmount),
            paymentMethod,
            paidAt: paymentPaidAt,
          }
        : null,
    };
  }

  async getCompanyBookings(
    companyId: number,
  ): Promise<CompanyBookingView[]> {
    if (!Number.isInteger(companyId) || companyId <= 0) {
      throw new BadRequestException(
        'Authenticated company is invalid.',
      );
    }

    const bookings =
      await this.bookingsRepository.findByCompanyId(
        companyId,
      );

    return bookings.map((booking) =>
      this.toCompanyBookingView(booking),
    );
  }

  async getCompanyBookingById(
    companyId: number,
    bookingId: number,
  ): Promise<CompanyBookingView> {
    if (!Number.isInteger(companyId) || companyId <= 0) {
      throw new BadRequestException(
        'Authenticated company is invalid.',
      );
    }

    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException(
        'Invalid booking ID.',
      );
    }

    const booking =
      await this.bookingsRepository.findByIdAndCompanyId(
        bookingId,
        companyId,
      );

    if (!booking) {
      throw new NotFoundException(
        'Booking not found.',
      );
    }

    return this.toCompanyBookingView(booking);
  }

  async updateCompanyBookingStatus(
    companyId: number,
    bookingId: number,
    status: BookingStatus,
  ): Promise<BookingView> {
    if (!Number.isInteger(companyId) || companyId <= 0) {
      throw new BadRequestException(
        'Authenticated company is invalid.',
      );
    }

    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException(
        'Invalid booking ID.',
      );
    }

    const booking =
      await this.bookingsRepository.findByIdAndCompanyId(
        bookingId,
        companyId,
      );

    if (!booking) {
      throw new NotFoundException(
        'Booking not found.',
      );
    }

    if (
      status === 'CANCELLED' &&
      booking.status !== 'PENDING'
    ) {
      throw new ConflictException(
        booking.status === 'CONFIRMED'
          ? 'Confirmed bookings cannot be cancelled until a refund workflow is available.'
          : `Cannot cancel a booking with status ${booking.status}.`,
      );
    }

    const allowedTransitions =
      BOOKING_STATUS_TRANSITIONS[booking.status];

    if (!allowedTransitions.includes(status)) {
      throw new ConflictException(
        `Cannot change booking status from ${booking.status} to ${status}.`,
      );
    }

    if (
      status === 'COMPLETED' &&
      booking.canComplete !== true
    ) {
      throw new ConflictException(
        'A booking can only be completed after the tour has ended.',
      );
    }

    if (
      status === 'CONFIRMED' &&
      !(await this.bookingsRepository.hasSuccessfulPaymentByIdAndCompanyId(
        bookingId,
        companyId,
      ))
    ) {
      throw new ConflictException(
        'A booking can only be confirmed after successful payment.',
      );
    }

    if (status === 'CANCELLED') {
      if (
        await this.bookingsRepository.hasSuccessfulPaymentByIdAndCompanyId(
          bookingId,
          companyId,
        )
      ) {
        throw new ConflictException(
          'A booking with a successful payment cannot be cancelled without a refund workflow.',
        );
      }

      const cancelledBooking =
        await this.bookingsRepository.cancelPendingByCompany(
          bookingId,
          companyId,
          booking.status,
        );

      if (!cancelledBooking) {
        const currentBooking =
          await this.bookingsRepository.findByIdAndCompanyId(
            bookingId,
            companyId,
          );

        if (!currentBooking) {
          throw new NotFoundException('Booking not found.');
        }

        if (currentBooking.status !== 'PENDING') {
          throw new ConflictException(
            `Booking status changed to ${currentBooking.status} before cancellation could be applied.`,
          );
        }

        throw new ConflictException(
          'A booking with a successful payment cannot be cancelled without a refund workflow.',
        );
      }

      this.realtimeService.emitToUser(
        cancelledBooking.userId,
        'booking.status.updated',
        {
          bookingId: cancelledBooking.id,
          status: cancelledBooking.status,
        },
      );

      return this.toBookingView(cancelledBooking);
    }

    const updatedBooking =
      await this.bookingsRepository.updateStatusByCompany(
        bookingId,
        companyId,
        status,
        booking.status,
      );

    if (!updatedBooking) {
      const currentBooking =
        await this.bookingsRepository.findByIdAndCompanyId(
          bookingId,
          companyId,
        );

      if (!currentBooking) {
        throw new NotFoundException(
          'Booking not found.',
        );
      }

      if (
        status === 'COMPLETED' &&
        currentBooking.status === booking.status
      ) {
        throw new ConflictException(
          'A booking can only be completed after the tour has ended.',
        );
      }

      throw new ConflictException(
        `Booking status changed to ${currentBooking.status} before the requested update could be applied.`,
      );
    }

    this.realtimeService.emitToUser(
      updatedBooking.userId,
      'booking.status.updated',
      {
        bookingId: updatedBooking.id,
        status: updatedBooking.status,
      },
    );

    return this.toBookingView(updatedBooking);
  }

  private async findDepartureForBooking(
    client: PoolClient,
    departureId: number,
  ): Promise<DepartureForBooking | null> {
    const hierarchy = await client.query<{
      tour_id: number;
      company_id: number;
    }>(
      `
        SELECT
          t.id AS tour_id,
          t.company_id
        FROM public.tour_departures td
        INNER JOIN public.tours t
          ON t.id = td.tour_id
        WHERE td.id = $1
      `,
      [departureId],
    );

    const hierarchyRow = hierarchy.rows[0];
    if (!hierarchyRow) {
      return null;
    }

    const company = await client.query<{
      id: number;
      status: string;
    }>(
      `
        SELECT id, status
        FROM public.companies
        WHERE id = $1
        FOR UPDATE
      `,
      [hierarchyRow.company_id],
    );

    const companyRow = company.rows[0];
    if (!companyRow || companyRow.status !== 'ACTIVE') {
      throw new ConflictException(
        'Tour company is not active and cannot accept new bookings.',
      );
    }

    const result =
      await client.query<DepartureRow>(
        `
          SELECT
            td.id,
            td.tour_id,
            td.departure_date,
            td.price_per_person,
            td.capacity,
            td.status,
            t.status AS tour_status,
            t.title AS tour_title,
            t.duration_days,
            c.name AS company_name
          FROM public.tours t
          INNER JOIN public.tour_departures td
            ON td.tour_id = t.id
          INNER JOIN public.companies c
            ON c.id = t.company_id
          WHERE t.id = $1
            AND t.company_id = $2
            AND td.id = $3
          FOR UPDATE OF t, td
        `,
        [
          hierarchyRow.tour_id,
          hierarchyRow.company_id,
          departureId,
        ],
      );

    const row = result.rows[0];

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      tourId: row.tour_id,
      departureDate: row.departure_date,
      tourTitle: row.tour_title,
      companyName: row.company_name,
      durationDays: row.duration_days,
      pricePerPerson: Number(
        row.price_per_person,
      ),
      capacity: row.capacity,
      status: row.status,
      tourStatus: row.tour_status,
    };
  }

  private async getReservedSlots(
    client: PoolClient,
    departureId: number,
  ): Promise<number> {
    const result =
      await client.query<ReservedSlotsRow>(
        `
          SELECT
            COALESCE(
              SUM(guest_count)
              FILTER (
                WHERE status IN (
                  'PENDING',
                  'CONFIRMED'
                )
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

  private async createBookingInTransaction(
    client: PoolClient,
    userId: number,
    dto: CreateBookingDto,
  ): Promise<BookingRecord> {
    const result =
      await client.query<BookingRow>(
        `
        INSERT INTO public.bookings (
            user_id,
            tour_departure_id,
            guest_count,
            unit_price,
            contact_name,
            contact_email,
            contact_phone,
            special_request,
            tour_title_snapshot,
            company_name_snapshot,
            departure_date_snapshot,
            duration_days_snapshot,
            currency_snapshot,
            snapshot_version
          )
        SELECT
            $1,
            $2,
            $3,
            td.price_per_person,
            $4,
            $5,
            $6,
            $7,
            t.title,
            c.name,
            td.departure_date,
            t.duration_days,
            'VND',
            1
        FROM public.tour_departures td
        INNER JOIN public.tours t
          ON t.id = td.tour_id
        INNER JOIN public.companies c
          ON c.id = t.company_id
        WHERE td.id = $2
          AND td.status = 'SCHEDULED'
          AND t.status = 'PUBLISHED'
          AND c.status = 'ACTIVE'
          RETURNING
            id,
            user_id,
            tour_departure_id,
            guest_count,
            unit_price,
            contact_name,
            contact_email,
            contact_phone,
            special_request,
            status,
            created_at,
            updated_at,
            tour_title_snapshot,
            company_name_snapshot,
            departure_date_snapshot,
            duration_days_snapshot,
            currency_snapshot,
            snapshot_version
        `,
        [
          userId,
          dto.tourDepartureId,
          dto.guestCount,
          dto.contactName.trim(),
          dto.contactEmail.trim(),
          dto.contactPhone,
          dto.specialRequest?.trim() || null,
        ],
      );

    const row = result.rows[0];

    if (!row) {
      throw new ConflictException(
        'Booking availability changed before the booking was created.',
      );
    }

    return this.mapBooking(row);
  }

  private mapBooking(
    row: BookingRow,
  ): BookingRecord {
    return {
      id: row.id,
      userId: row.user_id,
      tourDepartureId:
        row.tour_departure_id,
      guestCount: row.guest_count,
      unitPrice: Number(row.unit_price),
      contactName: row.contact_name,
      contactEmail: row.contact_email,
      contactPhone: row.contact_phone,
      specialRequest: row.special_request,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      tourTitle: row.tour_title_snapshot ?? undefined,
      companyName: row.company_name_snapshot ?? undefined,
      departureDate: row.departure_date_snapshot ?? undefined,
      durationDays: row.duration_days_snapshot ?? undefined,
      currency: row.currency_snapshot ?? undefined,
      historicalDataSource:
        row.snapshot_version === 1
          ? 'SNAPSHOT_V1'
          : 'LEGACY_LIVE',
    };
  }
}

interface DepartureRow {
  id: number;
  tour_id: number;
  departure_date: string;
  price_per_person: string | number;
  tour_title: string;
  company_name: string;
  duration_days: number;
  capacity: number;
  tour_status: 'DRAFT' | 'PUBLISHED' | 'PAUSED' | 'ARCHIVED';
  status:
    | 'SCHEDULED'
    | 'CLOSED'
    | 'CANCELLED'
    | 'COMPLETED';
}

interface ReservedSlotsRow {
  reserved_slots: number;
}

interface BookingRow {
  id: number;
  user_id: number;
  tour_departure_id: number;
  guest_count: number;
  unit_price: string | number;
  contact_name: string;
  contact_email: string;
  contact_phone: string | null;
  special_request: string | null;
  status:
    | 'PENDING'
    | 'CONFIRMED'
    | 'CANCELLED'
    | 'COMPLETED';
  created_at: Date;
  updated_at: Date;
  tour_title_snapshot: string | null;
  company_name_snapshot: string | null;
  departure_date_snapshot: string | null;
  duration_days_snapshot: number | null;
  currency_snapshot: string | null;
  snapshot_version: number | null;
}
