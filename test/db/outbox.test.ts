import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createTenant, inTx, insertTask, pgCode, pool, type TenantFixture, userCtx } from '../support/db';

describe('transactional outbox', () => {
  let t: TenantFixture;
  beforeAll(async () => {
    t = await createTenant('obx');
    // Start from an empty queue so claims in this file only see its own events.
    const m = pool('app_migrator');
    await m.query(`UPDATE app.outbox_event SET published_at = now() WHERE published_at IS NULL`);
  });
  afterAll(closePools);

  const eventsFor = async (taskId: string) =>
    (await pool('app_migrator').query(`SELECT event_type, payload FROM app.outbox_event WHERE aggregate_id = $1 ORDER BY seq`, [taskId])).rows;

  it('writes task.created.v1 in the same transaction as the insert', async () => {
    const r = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    const ev = await eventsFor(r.id);
    expect(ev.map((e) => e.event_type)).toEqual(['task.created.v1']);
    expect(ev[0].payload).toMatchObject({ task_id: r.id, number: r.number, sys_class_name: 'test_dummy', state: 'open' });
  });

  it('writes no event when the transaction rolls back', async () => {
    let id = '';
    await expect(
      inTx(pool('app_rw'), userCtx(t, t.alice), async (c) => {
        id = (await insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice })).id;
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await eventsFor(id)).toEqual([]);
  });

  it('emits state_changed and assigned events with before/after values', async () => {
    const r = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    await inTx(pool('app_rw'), userCtx(t, t.alice), (c) =>
      c.query(`UPDATE app.task SET state = 'in_progress', assigned_to = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id, t.bob]),
    );
    const ev = await eventsFor(r.id);
    expect(ev.map((e) => e.event_type)).toEqual(['task.created.v1', 'task.state_changed.v1', 'task.assigned.v1']);
    expect(ev[1].payload).toMatchObject({ from_state: 'open', to_state: 'in_progress', version: 2 });
    expect(ev[2].payload).toMatchObject({ assigned_to: t.bob, previous_assigned_to: null });
  });

  it('never hands the same event to two concurrent relays (SKIP LOCKED)', async () => {
    const rw = pool('app_rw', 20);
    await Promise.all(
      Array.from({ length: 50 }, () => inTx(rw, userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }))),
    );
    await pool('app_migrator').query(
      `UPDATE app.outbox_event SET published_at = now() WHERE published_at IS NULL AND id NOT IN (
         SELECT id FROM app.outbox_event ORDER BY seq DESC LIMIT 50)`,
    );
    const w = pool('app_worker', 10);
    const claims = await Promise.all(
      Array.from({ length: 5 }, () => w.query<{ id: string }>(`SELECT id FROM app.outbox_claim(20, interval '1 minute')`)),
    );
    const ids = claims.flatMap((c) => c.rows.map((r) => r.id));
    expect(ids.length).toBe(50);
    expect(new Set(ids).size).toBe(50);
    await w.query(`SELECT app.outbox_mark_published($1::uuid[])`, [ids]);
    const left = await w.query(`SELECT id FROM app.outbox_claim(100, interval '1 minute')`);
    expect(left.rowCount).toBe(0);
  });

  it('redelivers an event whose relay crashed before confirming (at-least-once)', async () => {
    const r = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    const w = pool('app_worker');
    const first = await w.query(`SELECT id, attempts FROM app.outbox_claim(10, interval '50 milliseconds')`);
    const eventId = await eventsId(r.id);
    const mine = first.rows.find((x) => x.id === eventId);
    expect(mine?.attempts).toBe(1);
    // Relay "crashes": no mark_published. After the lease, the event is due again.
    await new Promise((res) => setTimeout(res, 120));
    const second = await w.query(`SELECT id, attempts FROM app.outbox_claim(10, interval '1 minute')`);
    const again = second.rows.find((x) => x.id === mine!.id);
    expect(again?.attempts).toBe(2);
    await w.query(`SELECT app.outbox_mark_published($1::uuid[])`, [[mine!.id]]);
  });

  async function eventsId(taskId: string): Promise<string> {
    return (await pool('app_migrator').query(`SELECT id FROM app.outbox_event WHERE aggregate_id = $1`, [taskId])).rows[0].id;
  }

  it('lets a consumer process each event once (processed_event dedupe)', async () => {
    const eventId = '0190a000-0000-7000-8000-000000000001';
    const claim = () =>
      inTx(pool('app_worker'), { tenantId: t.tenantId, userId: t.system }, async (c) =>
        (await c.query<{ first: boolean }>(`SELECT app.claim_event('sla-engine', $1) AS first`, [eventId])).rows[0]!.first,
      );
    const results = await Promise.all([claim(), claim(), claim()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    // A different consumer gets its own copy.
    const other = await inTx(pool('app_worker'), { tenantId: t.tenantId, userId: t.system }, async (c) =>
      (await c.query(`SELECT app.claim_event('notification-engine', $1) AS first`, [eventId])).rows[0].first,
    );
    expect(other).toBe(true);
  });

  it('keeps the dedupe record only if the consumer side effect commits', async () => {
    const eventId = '0190a000-0000-7000-8000-000000000002';
    await expect(
      inTx(pool('app_worker'), { tenantId: t.tenantId, userId: t.system }, async (c) => {
        await c.query(`SELECT app.claim_event('sla-engine', $1)`, [eventId]);
        throw new Error('side effect failed');
      }),
    ).rejects.toThrow('side effect failed');
    const retry = await inTx(pool('app_worker'), { tenantId: t.tenantId, userId: t.system }, async (c) =>
      (await c.query(`SELECT app.claim_event('sla-engine', $1) AS first`, [eventId])).rows[0].first,
    );
    expect(retry).toBe(true);
  });

  it('does not let API roles read or claim the outbox', async () => {
    await expect(pool('app_rw').query(`SELECT 1 FROM app.outbox_event`)).rejects.toSatisfy((e) => pgCode(e) === '42501');
    await expect(pool('app_rw').query(`SELECT * FROM app.outbox_claim(1, interval '1 minute')`)).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
  });
});
