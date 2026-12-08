import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { type Job, Queue, Worker } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import { RedisService } from '../events/redis.service';

const QUEUE = 'platform.maintenance';

type MaintenanceJob = 'audit-partitions' | 'outbox-purge' | 'idempotency-purge' | 'processed-event-purge';

/**
 * Housekeeping on BullMQ job schedulers, so each job runs once per period no
 * matter how many worker instances are up. Purges delete in batches with
 * SKIP LOCKED to keep locks and WAL bursts small.
 */
@Injectable()
export class MaintenanceService implements OnApplicationShutdown {
  private readonly logger = new Logger(MaintenanceService.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async start(): Promise<void> {
    this.queue = new Queue(QUEUE, { connection: this.redis.connection() });
    const hour = 3_600_000;
    await this.queue.upsertJobScheduler('audit-partitions', { every: 24 * hour }, { name: 'audit-partitions' });
    await this.queue.upsertJobScheduler('outbox-purge', { every: hour }, { name: 'outbox-purge' });
    await this.queue.upsertJobScheduler('idempotency-purge', { every: hour }, { name: 'idempotency-purge' });
    await this.queue.upsertJobScheduler('processed-event-purge', { every: 6 * hour }, { name: 'processed-event-purge' });
    this.worker = new Worker(QUEUE, (job: Job) => this.run(job.name as MaintenanceJob), {
      connection: this.redis.connection().duplicate(),
      concurrency: 1,
    });
  }

  async run(job: MaintenanceJob): Promise<number> {
    const drain = async (sql: string, params: unknown[]): Promise<number> => {
      let total = 0;
      for (;;) {
        const { rows } = await this.db.query<{ n: number }>('worker', sql, params);
        const n = rows[0]?.n ?? 0;
        total += n;
        if (n === 0) return total;
      }
    };
    let n: number;
    switch (job) {
      case 'audit-partitions':
        n = (await this.db.query<{ n: number }>('worker', 'SELECT app.audit_ensure_partitions(3) AS n')).rows[0]?.n ?? 0;
        break;
      case 'outbox-purge':
        n = await drain(`SELECT app.outbox_purge(make_interval(days => $1), 5000) AS n`, [this.config.OUTBOX_RETENTION_DAYS]);
        break;
      case 'idempotency-purge':
        n = await drain('SELECT app.idempotency_purge(5000) AS n', []);
        break;
      case 'processed-event-purge':
        n = await drain(`SELECT app.processed_event_purge(make_interval(days => $1), 5000) AS n`, [
          this.config.PROCESSED_EVENT_RETENTION_DAYS,
        ]);
        break;
      default:
        throw new Error(`Unknown maintenance job ${job as string}`);
    }
    this.logger.log(`${job}: ${n}`);
    return n;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
