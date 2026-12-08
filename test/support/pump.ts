import { EventConsumerHost } from '../../src/platform/shared/events/event-consumer-host.service';
import { type OutboxRow, toDomainEvent } from '../../src/platform/shared/events/domain-event';
import type { RedisService } from '../../src/platform/shared/events/redis.service';
import { SubscriptionRegistry } from '../../src/platform/shared/events/subscription-registry';
import { pool } from './db';
import { database } from './engine';

/**
 * Delivers a tenant's outbox events to registered consumers in outbox order,
 * through the real consumer host (claim_event dedupe + worker transaction),
 * without Redis. Repeats until no consumer produced new events.
 */
export class EventPump {
  readonly registry = new SubscriptionRegistry();
  private readonly host = new EventConsumerHost(database(), {} as RedisService, this.registry);

  async drain(tenantId: string, maxRounds = 20): Promise<number> {
    let delivered = 0;
    for (let round = 0; round < maxRounds; round++) {
      const { rows } = await pool('app_migrator').query<OutboxRow>(
        `SELECT * FROM app.outbox_event WHERE tenant_id = $1 ORDER BY seq`,
        [tenantId],
      );
      let progressed = false;
      for (const row of rows) {
        const event = toDomainEvent(row);
        for (const consumer of this.registry.consumersFor(event.type)) {
          if (await this.host.handle(consumer, event)) {
            delivered++;
            progressed = true;
          }
        }
      }
      if (!progressed) return delivered;
    }
    throw new Error('event pump did not settle');
  }
}
