import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { type DomainEvent, EVENT_TYPE_PATTERN } from './domain-event';

export type EventHandler = (event: DomainEvent, tx: PoolClient) => Promise<void>;

export interface Subscription {
  /** Stable consumer name; also the processed_event.consumer key and queue suffix. */
  consumer: string;
  eventTypes: readonly string[];
  handler: EventHandler;
  /** Parallel jobs for this consumer; 1 keeps per-tenant event order. Default 4. */
  concurrency?: number;
}

const CONSUMER_PATTERN = /^[a-z][a-z0-9_.-]{1,99}$/;

/**
 * Engines declare which versioned events they consume. The outbox relay fans
 * each event out to one queue per subscribed consumer, so consumers never call
 * each other and a slow consumer does not delay the others.
 */
@Injectable()
export class SubscriptionRegistry {
  private readonly subs = new Map<string, Subscription>();

  register(sub: Subscription): void {
    if (!CONSUMER_PATTERN.test(sub.consumer)) throw new Error(`Invalid consumer name ${sub.consumer}`);
    if (this.subs.has(sub.consumer)) throw new Error(`Consumer ${sub.consumer} registered twice`);
    for (const t of sub.eventTypes) {
      if (!EVENT_TYPE_PATTERN.test(t)) throw new Error(`Event type ${t} must be versioned, e.g. task.created.v1`);
    }
    this.subs.set(sub.consumer, sub);
  }

  consumersFor(eventType: string): string[] {
    return [...this.subs.values()].filter((s) => s.eventTypes.includes(eventType)).map((s) => s.consumer);
  }

  all(): Subscription[] {
    return [...this.subs.values()];
  }

  get(consumer: string): Subscription | undefined {
    return this.subs.get(consumer);
  }
}

export const queueName = (consumer: string): string => `evt.${consumer}`;
