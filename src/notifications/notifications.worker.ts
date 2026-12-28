import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationsService } from './notifications.service';

@Injectable()
export class NotificationsWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private stopping = false;

  constructor(private readonly notifications: NotificationsService, private readonly config: ConfigService) {}

  onModuleInit() {
    if (this.config.get<string>('NOTIFICATIONS_WORKER_PAUSED') === 'true') return;
    this.timer = setInterval(() => { void this.tick(); }, 60000);
    this.timer.unref?.();
    void this.tick();
  }

  async tick() {
    if (this.stopping) return;
    if (this.active) return this.active;
    this.active = this.notifications.createDepartureReminders().then(() => undefined)
      .catch(() => { this.logger.warn('Departure reminders could not be persisted.'); })
      .finally(() => { this.active = undefined; });
    return this.active;
  }

  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }
}
