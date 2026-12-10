import { Test } from '@nestjs/testing';
import type { INestApplicationContext } from '@nestjs/common';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkerSharedModule } from '../../src/platform/shared/worker-shared.module';
import { EventConsumerHost } from '../../src/platform/shared/events/event-consumer-host.service';
import { OutboxRelayService } from '../../src/platform/shared/events/outbox-relay.service';
import { SubscriptionRegistry } from '../../src/platform/shared/events/subscription-registry';
import type { DomainEvent } from '../../src/platform/shared/events/domain-event';
import { MaintenanceService } from '../../src/platform/shared/maintenance/maintenance.service';
import { closePools, createTenant, inTx, insertTask, pool, type TenantFixture, userCtx } from '../support/db';
import { setTestEnv } from '../support/app';

describe('outbox relay and event consumers (BullMQ)', () => {
  let ctx: INestApplicationContext;
  let t: TenantFixture;
  const seen: DomainEvent[] = [];
  let failNext = false;

  beforeAll(async () => {
    setTestEnv();
    const redis = new Redis(process.env.REDIS_URL!);
    await redis.flushdb();
    await redis.quit();
    // Only this file's events: mark older ones as published.
    await pool('app_migrator').query(`UPDATE app.outbox_event SET published_at = now() WHERE published_at IS NULL`);
    t = await createTenant('evt');
    const moduleRef = await Test.createTestingModule({ imports: [WorkerSharedModule] }).compile();
    ctx = moduleRef;
    await ctx.init();
    ctx.get(SubscriptionRegistry).register({
      consumer: 'test.recorder',
      // One job at a time: the order test relies on it (the documented way to keep order).
      concurrency: 1,
      eventTypes: ['task.created.v1', 'task.state_changed.v1'],
      handler: async (event, tx) => {
        if (failNext) {
          failNext = false;
          throw new Error('transient failure');
        }
        // A side effect in the consumer's transaction, under the event's tenant RLS context.
        const { rows } = await tx.query(`SELECT app.ctx_tenant()::text AS tenant`);
        expect(rows[0].tenant).toBe(event.tenantId);
        seen.push(event);
      },
    });
    ctx.get(EventConsumerHost).start(2);
  });
  afterAll(async () => {
    await ctx.get(OutboxRelayService).stop();
    await ctx.close();
    await closePools();
  });

  const waitFor = async (cond: () => boolean, ms = 10_000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  it('delivers committed task events to subscribed consumers in order', async () => {
    const task = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    await inTx(pool('app_rw'), userCtx(t, t.alice), (c) =>
      c.query(`UPDATE app.task SET state = 'in_progress' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, task.id]),
    );
    const relay = ctx.get(OutboxRelayService);
    expect(await relay.relayOnce()).toBe(2);
    await waitFor(() => seen.filter((e) => e.aggregateId === task.id).length === 2);
    expect(seen.filter((e) => e.aggregateId === task.id).map((e) => e.type)).toEqual(['task.created.v1', 'task.state_changed.v1']);
  });

  it('processes a redelivered event once (consumer dedupe)', async () => {
    const task = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    const relay = ctx.get(OutboxRelayService);
    await relay.relayOnce();
    await waitFor(() => seen.some((e) => e.aggregateId === task.id));
    const event = seen.find((e) => e.aggregateId === task.id)!;
    // Simulate a duplicate delivery (relay crashed after enqueue, before mark_published).
    const host = ctx.get(EventConsumerHost);
    expect(await host.handle('test.recorder', event)).toBe(false);
    expect(seen.filter((e) => e.id === event.id)).toHaveLength(1);
  });

  it('retries a failed handler and commits nothing from the failed attempt', async () => {
    failNext = true;
    const task = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    await ctx.get(OutboxRelayService).relayOnce();
    await waitFor(() => seen.some((e) => e.aggregateId === task.id), 15_000);
    expect(seen.filter((e) => e.aggregateId === task.id)).toHaveLength(1);
  });

  it('runs maintenance jobs without error', async () => {
    const m = ctx.get(MaintenanceService);
    expect(await m.run('audit-partitions')).toBeGreaterThanOrEqual(0);
    expect(await m.run('outbox-purge')).toBeGreaterThanOrEqual(0);
    expect(await m.run('idempotency-purge')).toBeGreaterThanOrEqual(0);
    expect(await m.run('processed-event-purge')).toBeGreaterThanOrEqual(0);
  });
});
