import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createTenant, inTx, insertTask, pgConstraint, pool, type TenantFixture, userCtx } from '../support/db';

describe('task hierarchy', () => {
  let t: TenantFixture;
  beforeAll(async () => {
    t = await createTenant('hier');
  });
  afterAll(closePools);

  const rw = () => pool('app_rw');
  const ctx = () => userCtx(t, t.alice);
  const newTask = (parentId: string | null = null) =>
    inTx(rw(), ctx(), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice, parentId }));
  const setParent = (id: string, parentId: string | null) =>
    inTx(rw(), ctx(), (c) => c.query(`UPDATE app.task SET parent_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, id, parentId]));

  async function chain(length: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < length; i++) ids.push((await newTask(ids[i - 1] ?? null)).id);
    return ids;
  }

  it('rejects a task as its own parent', async () => {
    const a = await newTask();
    await expect(setParent(a.id, a.id)).rejects.toSatisfy((e) => pgConstraint(e) === 'task_hierarchy_self_parent');
  });

  it('rejects a direct cycle', async () => {
    const [a, b] = await chain(2);
    await expect(setParent(a!, b!)).rejects.toSatisfy((e) => pgConstraint(e) === 'task_hierarchy_cycle');
  });

  it('rejects an indirect cycle', async () => {
    const ids = await chain(5);
    await expect(setParent(ids[0]!, ids[4]!)).rejects.toSatisfy((e) => pgConstraint(e) === 'task_hierarchy_cycle');
  });

  it('allows depth 10 and rejects depth 11 on insert', async () => {
    const ids = await chain(10);
    await expect(newTask(ids[9]!)).rejects.toSatisfy((e) => pgConstraint(e) === 'task_hierarchy_depth');
  });

  it('rejects moving a subtree when the combined depth exceeds 10', async () => {
    const left = await chain(6);
    const right = await chain(5);
    // right root under left leaf: 6 + 5 = 11 levels.
    await expect(setParent(right[0]!, left[5]!)).rejects.toSatisfy((e) => pgConstraint(e) === 'task_hierarchy_depth');
    // under left[4]: 5 + 5 = 10 levels, allowed.
    await expect(setParent(right[0]!, left[4]!)).resolves.toBeTruthy();
  });

  it('prevents a cycle built by two concurrent moves', async () => {
    const a = await newTask();
    const b = await newTask();
    const results = await Promise.allSettled([setParent(a.id, b.id), setParent(b.id, a.id)]);
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    expect(ok).toBe(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(pgConstraint(rejected.reason)).toBe('task_hierarchy_cycle');
  });

  it('rejects a parent from another tenant', async () => {
    const other = await createTenant('hier-other');
    const foreign = await inTx(rw(), userCtx(other, other.alice), (c) =>
      insertTask(c, other.tenantId, { companyId: other.companyA, openedBy: other.alice }),
    );
    await expect(newTask(foreign.id)).rejects.toSatisfy((e) => pgConstraint(e) === 'task_parent_fk');
  });
});
