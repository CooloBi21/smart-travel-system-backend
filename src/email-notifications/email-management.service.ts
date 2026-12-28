import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';

import {
  EmailOutboxRepository,
  OutboxStatus,
} from './email-outbox.repository';

const statuses: OutboxStatus[] = [
  'PENDING',
  'PROCESSING',
  'RETRY_WAIT',
  'ACCEPTED',
  'BLOCKED',
  'FAILED',
  'UNKNOWN',
];

const eventTypes = [
  'WELCOME',
  'BOOKING_CONFIRMATION',
  'PARTNER_APPROVED',
  'PARTNER_NEED_INFO',
  'PARTNER_REJECTED',
  'PARTNER_CONTACT',
];

@Injectable()
export class EmailManagementService {
  private readonly logger = new Logger(
    EmailManagementService.name,
  );

  constructor(
    private readonly outbox: EmailOutboxRepository,
  ) {}

  async summary() {
    const rows = await this.outbox.summary();

    const counts = Object.fromEntries(
      statuses.map((status) => [status, 0]),
    ) as Record<OutboxStatus, number>;

    let total = 0;

    for (const row of rows) {
      counts[row.status as OutboxStatus] = Number(row.count);
      total += Number(row.count);
    }

    return { total, counts };
  }

  async list(query: {
    page?: string;
    pageSize?: string;
    status?: string;
    type?: string;
    search?: string;
  }) {
    const page = this.parseInteger(
      query.page, 1, 1, 100000,
    );

    const pageSize = this.parseInteger(
      query.pageSize, 20, 1, 100,
    );

    const status = query.status?.trim().toUpperCase();
    const type = query.type?.trim().toUpperCase();
    const search = query.search?.trim().slice(0, 120);

    if (status && !statuses.includes(status as OutboxStatus)) {
      throw new BadRequestException(
        'Invalid email status filter.',
      );
    }

    if (type && !eventTypes.includes(type)) {
      throw new BadRequestException(
        'Invalid email type filter.',
      );
    }

    const result = await this.outbox.list({
      page,
      pageSize,
      status,
      type,
      search,
    });

    return {
      rows: result.rows.map((row) => this.publicRow(row)),
      page,
      pageSize,
      total: result.total,
      pageCount: Math.ceil(result.total / pageSize),
    };
  }

  async details(id: number) {
    const row = await this.outbox.getById(id);

    if (!row) {
      throw new NotFoundException(
        'Email notification not found.',
      );
    }

    return this.publicRow(row);
  }

  async retry(id: number, adminId: number) {
    const row = await this.outbox.getById(id);

    if (!row) {
      throw new NotFoundException(
        'Email notification not found.',
      );
    }

    if (!row.retry_eligible) {
      throw new BadRequestException(
        'This notification is not eligible for retry.',
      );
    }

    const retried = await this.outbox.retry(id);

    this.logger.warn(
      `Manual email retry adminId=${adminId} outboxId=${id} result=${retried ? 'queued' : 'conflict'}`,
    );

    if (!retried) {
      throw new BadRequestException(
        'Notification state changed; refresh and try again.',
      );
    }

    return {
      id,
      status: 'PENDING',
      queued: true,
    };
  }

  private parseInteger(
    value: string | undefined,
    fallback: number,
    min: number,
    max: number,
  ): number {
    if (value === undefined || value === '') {
      return fallback;
    }

    const number = Number(value);

    if (
      !Number.isInteger(number) ||
      number < min ||
      number > max
    ) {
      throw new BadRequestException(
        'Invalid pagination value.',
      );
    }

    return number;
  }

  private publicRow<
    T extends { effective_recipient: string },
  >(row: T) {
    const {
      effective_recipient: recipient,
      ...safe
    } = row;

    return {
      ...safe,
      recipient,
    };
  }
}