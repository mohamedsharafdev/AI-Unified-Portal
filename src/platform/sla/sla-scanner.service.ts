import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';
import { DatabaseService } from '../shared/database/database.service';

/** Periodically marks warnings and breaches (the sla_scan function, SKIP LOCKED, safe with many workers). */
@Injectable()
export class SlaScannerService implements OnApplicationShutdown {
  private readonly logger = new Logger(SlaScannerService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.scanAll()
        .then(() => undefined)
        .catch((e: Error) => this.logger.error(`sla scan failed: ${e.message}`))
        .finally(() => (this.running = undefined));
    }, this.config.SLA_SCAN_INTERVAL_MS);
  }

  /** Scans until no due timer is left. Returns the number of events fired. */
  async scanAll(batch = 500): Promise<number> {
    let total = 0;
    for (;;) {
      const { rows } = await this.db.query<{ n: number }>('worker', 'SELECT app.sla_scan($1) AS n', [batch]);
      const n = rows[0]?.n ?? 0;
      total += n;
      if (n < batch) return total;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}
