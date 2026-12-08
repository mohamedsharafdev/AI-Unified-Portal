import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { type Job, Worker } from 'bullmq';
import { DatabaseService } from '../database/database.service';
import type { DomainEvent } from './domain-event';
import { RedisService } from './redis.service';
import { queueName, SubscriptionRegistry } from './subscription-registry';

/**
 * Runs every registered consumer. Each job is handled in one worker
 * transaction with the event's tenant as RLS context:
 *   claim_event(consumer, event id) -> handler -> commit.
 * A redelivered event finds its processed_event row and is skipped, so handlers
 * get exactly-once effects on top of at-least-once delivery.
 */
@Injectable()
export class EventConsumerHost implements OnApplicationShutdown {
  private readonly logger = new Logger(EventConsumerHost.name);
  private readonly workers: Worker[] = [];

  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
    private readonly registry: SubscriptionRegistry,
  ) {}

  start(concurrency = 4): void {
    if (this.workers.length > 0) return;
    for (const sub of this.registry.all()) {
      const worker = new Worker(queueName(sub.consumer), (job: Job<DomainEvent>) => this.handle(sub.consumer, job.data), {
        connection: this.redis.connection().duplicate(),
        concurrency: sub.concurrency ?? concurrency,
      });
      worker.on('failed', (job, err) => this.logger.warn(`${sub.consumer} failed on ${job?.data.type} ${job?.id}: ${err.message}`));
      this.workers.push(worker);
    }
  }

  /** Processes one event for one consumer. Returns false when it was a duplicate. */
  async handle(consumer: string, event: DomainEvent): Promise<boolean> {
    const sub = this.registry.get(consumer);
    if (!sub) throw new Error(`Unknown consumer ${consumer}`);
    return this.db.transaction('worker', { tenantId: event.tenantId, requestId: event.headers.request_id }, async (tx) => {
      const { rows } = await tx.query<{ first: boolean }>('SELECT app.claim_event($1, $2) AS first', [consumer, event.id]);
      if (!rows[0]?.first) return false;
      await sub.handler(event, tx);
      return true;
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.close()));
    this.workers.length = 0;
  }
}
