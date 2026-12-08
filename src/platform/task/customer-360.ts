import { Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { currentTx } from '../shared/database/request-context';

/** A customer reference. kind is defined by the module that owns customers (CRM, Phase 8). */
export interface CustomerRef {
  kind: string;
  id: string;
}

export interface Customer360Item {
  taskId: string;
  number: string | null;
  sysClassName: string;
  shortDescription: string;
  state: string;
  createdAt: string;
}

export interface Customer360Section {
  source: string;
  status: 'ok' | 'unavailable';
  items: Customer360Item[];
}

/**
 * Each module that holds customer-related tasks implements this interface and
 * registers it. The aggregator only talks to providers, never to module tables
 * (brief, Phase 8 gate: aggregation through the shared interface only).
 * Providers run inside the caller's transaction, so RLS applies to them.
 */
export interface Customer360Provider {
  readonly source: string;
  /** True when this provider understands the customer kind. */
  supports(kind: string): boolean;
  fetch(tx: PoolClient, customer: CustomerRef, limit: number): Promise<Customer360Item[]>;
}

@Injectable()
export class Customer360Aggregator {
  private readonly logger = new Logger(Customer360Aggregator.name);
  private readonly providers = new Map<string, Customer360Provider>();

  register(provider: Customer360Provider): void {
    if (this.providers.has(provider.source)) throw new Error(`Customer 360 provider already registered: ${provider.source}`);
    this.providers.set(provider.source, provider);
  }

  /**
   * Runs every provider that supports the kind. One failing provider does not
   * fail the view: its section is marked unavailable. Each provider runs in a
   * savepoint, so a failed query does not abort the request transaction.
   */
  async aggregate(customer: CustomerRef, limitPerSource = 20): Promise<Customer360Section[]> {
    const tx = currentTx();
    const out: Customer360Section[] = [];
    for (const p of [...this.providers.values()].sort((a, b) => a.source.localeCompare(b.source))) {
      if (!p.supports(customer.kind)) continue;
      await tx.query('SAVEPOINT customer_360');
      try {
        const items = await p.fetch(tx, customer, limitPerSource);
        await tx.query('RELEASE SAVEPOINT customer_360');
        out.push({ source: p.source, status: 'ok', items: items.slice(0, limitPerSource) });
      } catch (e) {
        await tx.query('ROLLBACK TO SAVEPOINT customer_360');
        this.logger.warn(`Customer 360 provider ${p.source} failed: ${(e as Error).message}`);
        out.push({ source: p.source, status: 'unavailable', items: [] });
      }
    }
    return out;
  }
}
