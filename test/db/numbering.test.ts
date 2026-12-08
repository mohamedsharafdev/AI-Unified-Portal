import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createTenant, inTx, insertTask, pgConstraint, pool, type TenantFixture, userCtx } from '../support/db';

describe('task numbering', () => {
  let t: TenantFixture;
  let t2: TenantFixture;

  beforeAll(async () => {
    t = await createTenant('num');
    t2 = await createTenant('num2');
  });
  afterAll(closePools);

  it('assigns 1000 unique, gap-free numbers under 1000 parallel inserts', async () => {
    const rw = pool('app_rw', 50);
    const ctx = userCtx(t, t.alice);
    const results = await Promise.all(
      Array.from({ length: 1000 }, () => inTx(rw, ctx, (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }))),
    );
    const numbers = results.map((r) => r.number);
    expect(new Set(numbers).size).toBe(1000);
    const sorted = numbers.map((n) => Number(n!.slice(3))).sort((a, b) => a - b);
    expect(sorted[0]).toBe(1);
    expect(sorted[999]).toBe(1000);
    expect(numbers.every((n) => /^TST\d{7}$/.test(n!))).toBe(true);
  });

  it('keeps separate counters per tenant and per prefix', async () => {
    const rw = pool('app_rw');
    const a = await inTx(rw, userCtx(t2, t2.alice), (c) =>
      insertTask(c, t2.tenantId, { companyId: t2.companyA, openedBy: t2.alice }),
    );
    const b = await inTx(rw, userCtx(t2, t2.alice), (c) =>
      insertTask(c, t2.tenantId, { sysClassName: 'test_other', companyId: t2.companyA, openedBy: t2.alice }),
    );
    expect(a.number).toBe('TST0000001');
    expect(b.number).toBe('TSO0000001');
  });

  it('rolls back the counter with the transaction (no gaps)', async () => {
    const rw = pool('app_rw');
    const ctx = userCtx(t2, t2.alice);
    await expect(
      inTx(rw, ctx, async (c) => {
        await insertTask(c, t2.tenantId, { companyId: t2.companyA, openedBy: t2.alice });
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    const next = await inTx(rw, ctx, (c) => insertTask(c, t2.tenantId, { companyId: t2.companyA, openedBy: t2.alice }));
    expect(next.number).toBe('TST0000002');
  });

  it('leaves drafts unnumbered and numbers them on submit', async () => {
    const rw = pool('app_rw');
    const ctx = userCtx(t2, t2.alice);
    const draft = await inTx(rw, ctx, (c) =>
      insertTask(c, t2.tenantId, { companyId: t2.companyA, openedBy: t2.alice, state: 'draft' }),
    );
    expect(draft.number).toBeNull();
    const submitted = await inTx(rw, ctx, async (c) =>
      (await c.query(`UPDATE app.task SET state = 'open' WHERE tenant_id = $1 AND id = $2 RETURNING number`, [t2.tenantId, draft.id])).rows[0],
    );
    expect(submitted.number).toMatch(/^TST\d{7}$/);
  });

  it('rejects client-supplied numbers and changes to an assigned number', async () => {
    const rw = pool('app_rw');
    const ctx = userCtx(t2, t2.alice);
    await expect(
      inTx(rw, ctx, (c) =>
        c.query(
          `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, short_description, number)
           VALUES ($1, $2, 'test_dummy', $3, 'open', 'x', 'TST9999999')`,
          [t2.tenantId, t2.companyA, t2.alice],
        ),
      ),
    ).rejects.toSatisfy((e) => pgConstraint(e) === 'task_number_assigned');

    const task = await inTx(rw, ctx, (c) => insertTask(c, t2.tenantId, { companyId: t2.companyA, openedBy: t2.alice }));
    await expect(
      inTx(rw, ctx, (c) => c.query(`UPDATE app.task SET number = 'TST0000099' WHERE tenant_id = $1 AND id = $2`, [t2.tenantId, task.id])),
    ).rejects.toSatisfy((e) => pgConstraint(e) === 'task_number_immutable');
  });
});
