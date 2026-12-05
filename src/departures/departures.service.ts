import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { ToursRepository } from '../tours/repositories/tours.repository';
import {
  CreateDepartureInput,
  DepartureStatus,
  DeparturesRepository,
  UpdateDepartureInput,
} from './repositories/departures.repository';

interface ActiveCompanyContext {
  id: number;
}

const DEPARTURE_STATUS_TRANSITIONS: Record<
  DepartureStatus,
  readonly DepartureStatus[]
> = {
  SCHEDULED: [
    'CLOSED',
    'CANCELLED',
    'COMPLETED',
  ],

  CLOSED: [
    'SCHEDULED',
    'CANCELLED',
    'COMPLETED',
  ],

  CANCELLED: [],

  COMPLETED: [],
};

@Injectable()
export class DeparturesService {
  constructor(
    private readonly departuresRepository: DeparturesRepository,
    private readonly toursRepository: ToursRepository,
  ) {}

  async getDepartures(
    company: ActiveCompanyContext,
    tourId: number,
  ) {
    await this.ensureTourBelongsToCompany(company.id, tourId);

    return this.departuresRepository.findAllByTourId(tourId);
  }

  async getDeparture(
    company: ActiveCompanyContext,
    tourId: number,
    departureId: number,
  ) {
    await this.ensureTourBelongsToCompany(company.id, tourId);

    const departure =
      await this.departuresRepository.findByIdAndTourId(
        departureId,
        tourId,
      );

    if (!departure) {
      throw new NotFoundException(
        'Không tìm thấy ngày khởi hành.',
      );
    }

    return departure;
  }

  async createDeparture(
    company: ActiveCompanyContext,
    tourId: number,
    input: CreateDepartureInput,
  ) {
    await this.ensureTourBelongsToCompany(company.id, tourId);
    this.assertFutureDepartureDate(input.departureDate);

    const existing =
      await this.departuresRepository.findByTourAndDate(
        tourId,
        input.departureDate,
      );

    if (existing) {
      throw new ConflictException(
        'Tour đã có ngày khởi hành này.',
      );
    }

    try {
      return await this.departuresRepository.create({
        ...input,
        tourId,
      });
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        throw new ConflictException(
          'Tour đã có ngày khởi hành này.',
        );
      }

      throw error;
    }
  }

  async updateDeparture(
    company: ActiveCompanyContext,
    tourId: number,
    departureId: number,
    input: UpdateDepartureInput,
  ) {
    await this.ensureTourBelongsToCompany(company.id, tourId);

    const existing =
      await this.departuresRepository.findByIdAndTourId(
        departureId,
        tourId,
      );

    if (!existing) {
      throw new NotFoundException(
        'Không tìm thấy ngày khởi hành.',
      );
    }

    if (input.departureDate !== undefined) {
      this.assertFutureDepartureDate(input.departureDate);
    }

    if (
      input.departureDate !== undefined &&
      input.departureDate !== existing.departureDate
    ) {
      const duplicate =
        await this.departuresRepository.findByTourAndDate(
          tourId,
          input.departureDate,
        );

      if (
        duplicate &&
        duplicate.id !== departureId
      ) {
        throw new ConflictException(
          'Tour đã có ngày khởi hành này.',
        );
      }
    }

    try {
      const updateResult =
        await this.departuresRepository.updateWithCapacityCheck(
          departureId,
          tourId,
          input,
        );

      if (!updateResult.departure) {
        throw new NotFoundException(
          'Không tìm thấy ngày khởi hành.',
        );
      }

      if (updateResult.terminalStatus) {
        throw new ConflictException(
          `Cannot edit a departure with status ${updateResult.terminalStatus}.`,
        );
      }

      if (updateResult.dateChangeBlocked) {
        throw new ConflictException(
          'Cannot change the departure date after booking history exists.',
        );
      }

      if (updateResult.capacityExceeded) {
        throw new ConflictException(
          'Sức chứa mới không được nhỏ hơn số chỗ đã đặt (' +
            updateResult.reservedSlots +
            ').',
        );
      }

      return updateResult.departure;
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        throw new ConflictException(
          'Tour đã có ngày khởi hành này.',
        );
      }

      throw error;
    }
  }

  async updateDepartureStatus(
    company: ActiveCompanyContext,
    tourId: number,
    departureId: number,
    status: DepartureStatus,
  ) {
    await this.ensureTourBelongsToCompany(company.id, tourId);

    const existing =
      await this.departuresRepository.findByIdAndTourId(
        departureId,
        tourId,
      );

    if (!existing) {
      throw new NotFoundException(
        'Không tìm thấy ngày khởi hành.',
      );
    }

    if (existing.status === status) {
      return existing;
    }

    if (
      !DEPARTURE_STATUS_TRANSITIONS[
        existing.status
      ].includes(status)
    ) {
      throw new BadRequestException(
        'Không thể chuyển trạng thái ngày khởi hành từ ' +
          existing.status +
          ' sang ' +
          status +
          '.',
      );
    }

    if (
      status === 'CANCELLED' &&
      (await this.departuresRepository.hasBookings(
        departureId,
        tourId,
      ))
    ) {
      throw new ConflictException(
        'Cannot cancel a departure with booking history until a reschedule/refund workflow is available.',
      );
    }

    if (
      status === 'COMPLETED' &&
      !(await this.departuresRepository.canComplete(
        departureId,
        tourId,
      ))
    ) {
      throw new ConflictException(
        'A departure can only be completed after the tour has ended.',
      );
    }

    const updatedDeparture =
      await this.departuresRepository.updateStatus(
      departureId,
      tourId,
      status,
      existing.status,
    );

    if (!updatedDeparture) {
      throw new ConflictException(
        'Departure status changed before the update could be applied.',
      );
    }

    return updatedDeparture;
  }

  async deleteDeparture(
    company: ActiveCompanyContext,
    tourId: number,
    departureId: number,
  ) {
    await this.ensureTourBelongsToCompany(company.id, tourId);

    const existing =
      await this.departuresRepository.findByIdAndTourId(
        departureId,
        tourId,
      );

    if (!existing) {
      throw new NotFoundException(
        'Không tìm thấy ngày khởi hành.',
      );
    }

    if (
      await this.departuresRepository.hasBookings(
        departureId,
        tourId,
      )
    ) {
      throw new ConflictException(
        'Cannot delete a departure that has booking history.',
      );
    }

    const deleted =
      await this.departuresRepository.delete(
        departureId,
        tourId,
      );

    if (!deleted) {
      throw new NotFoundException(
        'Không tìm thấy ngày khởi hành.',
      );
    }

    return {
      status: 'success',
      message: 'Xóa ngày khởi hành thành công.',
    };
  }

  private async ensureTourBelongsToCompany(
    companyId: number,
    tourId: number,
  ): Promise<void> {
    const tour =
      await this.toursRepository.findByIdAndCompanyId(
        tourId,
        companyId,
      );

    if (!tour) {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp hiện tại.',
      );
    }
  }

  private assertFutureDepartureDate(departureDate: string): void {
    const todayInVietnam = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    if (departureDate <= todayInVietnam) {
      throw new BadRequestException(
        'Departure date must be in the future.',
      );
    }
  }

  private isUniqueViolation(error: unknown): boolean {
    if (
      typeof error !== 'object' ||
      error === null
    ) {
      return false;
    }

    const databaseError =
      error as { code?: string };

    return databaseError.code === '23505';
  }
}
