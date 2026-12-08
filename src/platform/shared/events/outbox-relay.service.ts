import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import { type OutboxRow, toDomainEvent } from './domain-event';
import { RedisService } from './redis.service';
import { queueName, SubscriptionRegistry } from './subscription-registry';

/**
 * Moves committed outbox rows to BullMQ, at least once.
 * claim (lease) -> enqueue one job per subscribed consumer -> mark published.
 * The BullMQ jobId is "<event id>" per consumer queue, so a re-delivered event
 * that is still queued is not enqueued twice; consumers still dedupe through
 * processed_event because a job can run again after a worker crash.
 */
@Injectable()
export class OutboxRelayService implements OnApplicationShutdown {
  private readonly logger = new Logger(OutboxRelayService.name);
  private readonly queues = new Map<string, Queue>();
  private running = false;
  private loop?: Promise<void>;

  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
    private readonly registry: SubscriptionRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loop;
    await Promise.all([...this.queues.values()].map((q) => q.close()));
    this.queues.clear();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stop();
  }

  /** One relay pass. Returns the number of events published. Exposed for tests and drills. */
  async relayOnce(): Promise<number> {
    const { rows } = await this.db.query<OutboxRow>('worker', 'SELECT * FROM app.outbox_claim($1, make_interval(secs => $2))', [
      this.config.OUTBOX_BATCH_SIZE,
      this.config.OUTBOX_LEASE_SECONDS,
    ]);
    if (rows.length === 0) return 0;
    rows.sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1));

    const published: string[] = [];
    for (const row of rows) {
      const event = toDomainEvent(row);
      try {
        for (const consumer of this.registry.consumersFor(event.type)) {
          await this.queue(consumer).add(event.type, event, {
            jobId: event.id,
            attempts: 10,
            backoff: { type: 'exponential', delay: 1000 },
            removeOnComplete: { age: 24 * 3600, count: 10_000 },
            removeOnFail: false,
          });
        }
        published.push(event.id);
      } catch (err) {
        const delayMs = Math.min(60_000 * 2 ** Math.min(row.attempts, 6), 3_600_000);
        this.logger.warn(`publish failed for ${event.type} ${event.id}: ${(err as Error).message}`);
        await this.db.query('worker', 'SELECT app.outbox_mark_failed($1, $2, now() + make_interval(secs => $3))', [
          event.id,
          (err as Error).message,
          delayMs / 1000,
        ]);
      }
    }
    if (published.length > 0) {
      await this.db.query('worker', 'SELECT app.outbox_mark_published($1::uuid[])', [published]);
    }
    return published.length;
  }

  private queue(consumer: string): Queue {
    let q = this.queues.get(consumer);
    if (!q) {
      q = new Queue(queueName(consumer), { connection: this.redis.connection() });
      this.queues.set(consumer, q);
    }
    return q;
  }

  private async run(): Promise<void> {
    while (this.running) {
      let n = 0;
      try {
        n = await this.relayOnce();
      } catch (err) {
        this.logger.error(`relay pass failed: ${(err as Error).message}`);
      }
      if (n < this.config.OUTBOX_BATCH_SIZE) {
        await new Promise((r) => setTimeout(r, this.config.OUTBOX_POLL_INTERVAL_MS));
      }
    }
  }
}
