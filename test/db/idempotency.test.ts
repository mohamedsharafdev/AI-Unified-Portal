import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createTenant, inTx, pgConstraint, pool, type TenantFixture, userCtx } from '../support/db';

describe('idempotency_key', () => {
  let t: TenantFixture;
  beforeAll(async () => {
    t = await createTenant('idem');
  });
  afterAll(closePools);

  const insertKey = `INSERT INTO app.idempotency_key (tenant_id, user_id, key, method, path, request_hash)
                     VALUES ($1, $2, $3, 'POST', '/api/v1/tasks', 'h1') ON CONFLICT DO NOTHING`;
  const complete = `UPDATE app.idempotency_key SET response_status = 201, response_body = '{"ok":true}'
                     WHERE tenant_id = $1 AND user_id = $2 AND key = $3`;

  it('refuses to commit a key without its response', async () => {
    await expect(
      inTx(pool('app_rw'), userCtx(t, t.alice), (c) => c.query(insertKey, [t.tenantId, t.alice, 'key-incomplete-1'])),
    ).rejects.toSatisfy((e) => pgConstraint(e) === 'idempotency_key_completed');
  });

  it('makes a concurrent duplicate wait, then see the stored response', async () => {
    const rw = pool('app_rw');
    const key = 'key-concurrent-1';
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => (releaseFirst = r));

    const first = inTx(rw, userCtx(t, t.alice), async (c) => {
      const ins = await c.query(insertKey, [t.tenantId, t.alice, key]);
      await gate; // business work in progress
      await c.query(complete, [t.tenantId, t.alice, key]);
      return ins.rowCount;
    });
    await new Promise((r) => setTimeout(r, 50));
    const second = inTx(rw, userCtx(t, t.alice), async (c) => {
      const ins = await c.query(insertKey, [t.tenantId, t.alice, key]); // blocks until first commits
      const stored = await c.query(`SELECT response_status FROM app.idempotency_key WHERE tenant_id = $1 AND user_id = $2 AND key = $3`, [
        t.tenantId,
        t.alice,
        key,
      ]);
      return { inserted: ins.rowCount, status: stored.rows[0]?.response_status };
    });
    setTimeout(releaseFirst, 100);
    expect(await first).toBe(1);
    expect(await second).toEqual({ inserted: 0, status: 201 });
  });

  it('drops the key when the request fails so the client can retry', async () => {
    const key = 'key-retry-0001';
    await expect(
      inTx(pool('app_rw'), userCtx(t, t.alice), async (c) => {
        await c.query(insertKey, [t.tenantId, t.alice, key]);
        throw new Error('handler failed');
      }),
    ).rejects.toThrow('handler failed');
    const retried = await inTx(pool('app_rw'), userCtx(t, t.alice), async (c) => {
      const r = await c.query(insertKey, [t.tenantId, t.alice, key]);
      await c.query(complete, [t.tenantId, t.alice, key]);
      return r.rowCount;
    });
    expect(retried).toBe(1);
  });

  it('scopes keys to the user: another user cannot see or reuse them', async () => {
    const key = 'key-scoped-0001';
    await inTx(pool('app_rw'), userCtx(t, t.alice), async (c) => {
      await c.query(insertKey, [t.tenantId, t.alice, key]);
      await c.query(complete, [t.tenantId, t.alice, key]);
    });
    const seen = await inTx(pool('app_rw'), userCtx(t, t.bob), (c) => c.query(`SELECT 1 FROM app.idempotency_key WHERE key = $1`, [key]));
    expect(seen.rowCount).toBe(0);
  });
});
