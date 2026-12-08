import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createTenant, inTx, insertTask, pgCode, pool, type TenantFixture, userCtx } from '../support/db';

describe('sys_audit', () => {
  let t: TenantFixture;
  let taskId: string;
  beforeAll(async () => {
    t = await createTenant('aud');
    taskId = (
      await inTx(pool('app_rw'), userCtx(t, t.alice, { requestId: 'req-1' }), (c) =>
        insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }),
      )
    ).id;
  });
  afterAll(closePools);

  const auditRows = (rowId: string) =>
    inTx(pool('app_audit'), { tenantId: t.tenantId }, async (c) =>
      (
        await c.query(
          `SELECT action, table_name, actor_id, changed_fields, request_id FROM app.sys_audit
            WHERE tenant_id = $1 AND row_pk ->> 'id' = $2 ORDER BY occurred_at, id`,
          [t.tenantId, rowId],
        )
      ).rows,
    );

  it('records inserts and updates with actor, request and changed fields', async () => {
    await inTx(pool('app_rw'), userCtx(t, t.alice, { requestId: 'req-2' }), (c) =>
      c.query(`UPDATE app.task SET priority = 2 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, taskId]),
    );
    const rows = (await auditRows(taskId)).filter((r) => r.table_name === 'app.task');
    expect(rows.map((r) => r.action)).toEqual(['insert', 'update']);
    expect(rows[0].actor_id).toBe(t.alice);
    expect(rows[0].request_id).toBe('req-1');
    expect(rows[1].changed_fields).toEqual(['priority']);
  });

  it('records reads through audit_read', async () => {
    await inTx(pool('app_rw'), userCtx(t, t.bob), (c) =>
      c.query(`SELECT app.audit_read('app.task', jsonb_build_object('tenant_id', $1::uuid, 'id', $2::uuid))`, [t.tenantId, taskId]),
    );
    const reads = (await auditRows(taskId)).filter((r) => r.action === 'read');
    expect(reads).toHaveLength(1);
    expect(reads[0].actor_id).toBe(t.bob);
  });

  it('gives runtime roles no direct access', async () => {
    for (const role of ['app_rw', 'app_worker', 'app_ro'] as const) {
      await expect(
        inTx(pool(role), userCtx(t, t.alice), (c) => c.query(`SELECT 1 FROM app.sys_audit LIMIT 1`)),
      ).rejects.toSatisfy((e) => pgCode(e) === '42501');
    }
    await expect(
      inTx(pool('app_rw'), userCtx(t, t.alice), (c) =>
        c.query(`INSERT INTO app.sys_audit (action, table_name, row_pk) VALUES ('insert', 'x', '{}')`),
      ),
    ).rejects.toSatisfy((e) => pgCode(e) === '42501');
  });

  it('blocks UPDATE, DELETE and TRUNCATE even for the table owner', async () => {
    const m = pool('app_migrator');
    await expect(m.query(`UPDATE app.sys_audit SET action = 'delete' WHERE tenant_id = $1`, [t.tenantId])).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
    await expect(m.query(`DELETE FROM app.sys_audit WHERE tenant_id = $1`, [t.tenantId])).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
    await expect(m.query(`TRUNCATE app.sys_audit`)).rejects.toSatisfy((e) => pgCode(e) === '42501');
    const partition = (await m.query<{ p: string }>(`SELECT 'app.sys_audit_' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMM') AS p`)).rows[0]!.p;
    await expect(m.query(`DELETE FROM ${partition}`)).rejects.toSatisfy((e) => pgCode(e) === '42501');
    await expect(m.query(`UPDATE ${partition} SET action = 'read'`)).rejects.toSatisfy((e) => pgCode(e) === '42501');
  });

  it('scopes auditors to their tenant', async () => {
    const other = await createTenant('aud-other');
    const rows = await inTx(pool('app_audit'), { tenantId: other.tenantId }, (c) =>
      c.query(`SELECT 1 FROM app.sys_audit WHERE tenant_id = $1`, [t.tenantId]),
    );
    expect(rows.rowCount).toBe(0);
  });

  it('creates monthly partitions idempotently', async () => {
    const created = await inTx(pool('app_worker'), null, async (c) => (await c.query(`SELECT app.audit_ensure_partitions(3) AS n`)).rows[0].n);
    expect(created).toBe(0);
  });
});
