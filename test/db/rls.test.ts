import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createTenant, inTx, insertTask, pgCode, pool, type TenantFixture, userCtx } from '../support/db';

describe('row-level security', () => {
  let t1: TenantFixture;
  let t2: TenantFixture;
  let t1Task: string; // company A, opened by alice
  let t1TaskB: string; // company B, opened by carol
  let t1GroupTask: string; // company A, opened by bob, assigned to Operations
  let t2Task: string;

  beforeAll(async () => {
    t1 = await createTenant('rls1');
    t2 = await createTenant('rls2');
    const rw = pool('app_rw');
    t1Task = (await inTx(rw, userCtx(t1, t1.alice), (c) => insertTask(c, t1.tenantId, { companyId: t1.companyA, openedBy: t1.alice }))).id;
    t1TaskB = (await inTx(rw, userCtx(t1, t1.carol), (c) => insertTask(c, t1.tenantId, { companyId: t1.companyB, openedBy: t1.carol }))).id;
    t1GroupTask = (
      await inTx(rw, userCtx(t1, t1.bob), (c) =>
        insertTask(c, t1.tenantId, { companyId: t1.companyA, openedBy: t1.bob, assignmentGroupId: t1.groupOps }),
      )
    ).id;
    t2Task = (await inTx(rw, userCtx(t2, t2.alice), (c) => insertTask(c, t2.tenantId, { companyId: t2.companyA, openedBy: t2.alice }))).id;
  });
  afterAll(closePools);

  const visibleIds = async (ctx: Parameters<typeof inTx>[1], role: 'app_rw' | 'app_ro' | 'app_worker' = 'app_rw') =>
    inTx(pool(role), ctx, async (c) => (await c.query<{ id: string }>(`SELECT id FROM app.task`)).rows.map((r) => r.id));

  it('shows nothing without a request context (fails closed)', async () => {
    expect(await visibleIds(null)).toEqual([]);
    expect(await visibleIds(null, 'app_worker')).toEqual([]);
  });

  it('isolates tenants even for task.read_all and for workers', async () => {
    const all1 = await visibleIds(userCtx(t1, t1.alice, { roles: ['task.read_all'], companyIds: [t1.companyA, t1.companyB] }));
    expect(all1).toContain(t1Task);
    expect(all1).not.toContain(t2Task);
    const worker1 = await visibleIds({ tenantId: t1.tenantId, userId: t1.system }, 'app_worker');
    expect(worker1).toContain(t1TaskB);
    expect(worker1).not.toContain(t2Task);
  });

  it('cannot read another tenant by naming its id', async () => {
    const rows = await inTx(pool('app_rw'), userCtx(t1, t1.alice, { roles: ['task.read_all'] }), (c) =>
      c.query(`SELECT * FROM app.task WHERE id = $1`, [t2Task]),
    );
    expect(rows.rowCount).toBe(0);
  });

  it('cannot write into another tenant', async () => {
    await expect(
      inTx(pool('app_rw'), userCtx(t1, t1.alice), (c) =>
        insertTask(c, t2.tenantId, { companyId: t2.companyA, openedBy: t1.alice }),
      ),
    ).rejects.toSatisfy((e) => pgCode(e) === '42501');
    const updated = await inTx(pool('app_rw'), userCtx(t1, t1.alice, { roles: ['task.write_all'] }), (c) =>
      c.query(`UPDATE app.task SET priority = 1 WHERE id = $1`, [t2Task]),
    );
    expect(updated.rowCount).toBe(0);
  });

  it('isolates companies inside a tenant', async () => {
    const aOnly = await visibleIds(userCtx(t1, t1.alice, { roles: ['task.read_all'], companyIds: [t1.companyA] }));
    expect(aOnly).toContain(t1Task);
    expect(aOnly).not.toContain(t1TaskB);
    const bOnly = await visibleIds(userCtx(t1, t1.carol, { roles: ['task.read_all'], companyIds: [t1.companyB] }));
    expect(bOnly).toEqual([t1TaskB]);
  });

  it('cannot create a task in a company outside the user scope', async () => {
    await expect(
      inTx(pool('app_rw'), userCtx(t1, t1.alice), (c) => insertTask(c, t1.tenantId, { companyId: t1.companyB, openedBy: t1.alice })),
    ).rejects.toSatisfy((e) => pgCode(e) === '42501');
  });

  it('limits participants: opener sees own task, group members see group tasks', async () => {
    const alice = await visibleIds(userCtx(t1, t1.alice));
    expect(alice).toContain(t1Task);
    expect(alice).not.toContain(t1GroupTask);

    const aliceInOps = await visibleIds(userCtx(t1, t1.alice, { groupIds: [t1.groupOps] }));
    expect(aliceInOps).toContain(t1GroupTask);

    const aliceInFinance = await visibleIds(userCtx(t1, t1.alice, { groupIds: [t1.groupFinance] }));
    expect(aliceInFinance).not.toContain(t1GroupTask);
  });

  it('cannot open a task on behalf of someone else without the role', async () => {
    await expect(
      inTx(pool('app_rw'), userCtx(t1, t1.alice), (c) => insertTask(c, t1.tenantId, { companyId: t1.companyA, openedBy: t1.bob })),
    ).rejects.toSatisfy((e) => pgCode(e) === '42501');
  });

  it('applies the parent task visibility to extension rows and task_text', async () => {
    await inTx(pool('app_rw'), userCtx(t1, t1.alice), (c) =>
      c.query(`INSERT INTO app.task_text (tenant_id, task_id, description) VALUES ($1, $2, 'secret')`, [t1.tenantId, t1Task]),
    );
    const asBob = await inTx(pool('app_rw'), userCtx(t1, t1.bob), async (c) => ({
      ext: (await c.query(`SELECT id FROM app.test_dummy WHERE id = $1`, [t1Task])).rowCount,
      text: (await c.query(`SELECT 1 FROM app.task_text WHERE task_id = $1`, [t1Task])).rowCount,
    }));
    expect(asBob).toEqual({ ext: 0, text: 0 });
    const asAlice = await inTx(pool('app_rw'), userCtx(t1, t1.alice), async (c) => ({
      ext: (await c.query(`SELECT id FROM app.test_dummy WHERE id = $1`, [t1Task])).rowCount,
      text: (await c.query(`SELECT 1 FROM app.task_text WHERE task_id = $1`, [t1Task])).rowCount,
    }));
    expect(asAlice).toEqual({ ext: 1, text: 1 });
  });

  it('isolates identity tables by tenant', async () => {
    const users = await inTx(pool('app_rw'), userCtx(t1, t1.alice), async (c) =>
      (await c.query<{ tenant_id: string }>(`SELECT DISTINCT tenant_id FROM app.app_user`)).rows,
    );
    expect(users).toEqual([{ tenant_id: t1.tenantId }]);
  });

  it('lets app_ro read under the same rules but never write', async () => {
    const ro = await visibleIds(userCtx(t1, t1.alice), 'app_ro');
    expect(ro).toContain(t1Task);
    await expect(
      inTx(pool('app_ro'), userCtx(t1, t1.alice), (c) => c.query(`UPDATE app.task SET priority = 1 WHERE id = $1`, [t1Task])),
    ).rejects.toSatisfy((e) => pgCode(e) === '25006' || pgCode(e) === '42501');
  });
});
