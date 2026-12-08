import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createTenant, inTx, insertTask, pgCode, pgConstraint, pool, type TenantFixture, userCtx } from '../support/db';

describe('class consistency of extension tables', () => {
  let t: TenantFixture;
  beforeAll(async () => {
    t = await createTenant('cls');
  });
  afterAll(closePools);

  const ctx = () => userCtx(t, t.alice);

  it('accepts a task with its matching extension row', async () => {
    const r = await inTx(pool('app_rw'), ctx(), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    expect(r.id).toBeTruthy();
  });

  it('rejects an extension row attached to a task of another class (composite FK)', async () => {
    await expect(
      inTx(pool('app_rw'), ctx(), (c) =>
        insertTask(c, t.tenantId, { sysClassName: 'test_other', extensionTable: 'app.test_dummy', companyId: t.companyA, openedBy: t.alice }),
      ),
    ).rejects.toSatisfy((e) => pgCode(e) === '23503' && pgConstraint(e) === 'test_dummy_task_fk');
  });

  it('rejects an extension row that claims the wrong class (CHECK)', async () => {
    await expect(
      inTx(pool('app_rw'), ctx(), async (c) => {
        const { rows } = await c.query(
          `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, short_description)
           VALUES ($1, $2, 'test_other', $3, 'open', 'x') RETURNING id`,
          [t.tenantId, t.companyA, t.alice],
        );
        await c.query(`INSERT INTO app.test_dummy (tenant_id, id, sys_class_name) VALUES ($1, $2, 'test_other')`, [t.tenantId, rows[0].id]);
      }),
    ).rejects.toSatisfy((e) => pgConstraint(e) === 'test_dummy_class_ck');
  });

  it('rejects a task without an extension row at commit (deferred trigger)', async () => {
    await expect(
      inTx(pool('app_rw'), ctx(), (c) =>
        c.query(
          `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, short_description)
           VALUES ($1, $2, 'test_dummy', $3, 'open', 'orphan')`,
          [t.tenantId, t.companyA, t.alice],
        ),
      ),
    ).rejects.toSatisfy((e) => pgConstraint(e) === 'task_extension_required');
  });

  it('rejects a second extension row for the same task', async () => {
    await expect(
      inTx(pool('app_rw'), ctx(), async (c) => {
        const r = await insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice });
        await c.query(`INSERT INTO app.test_dummy (tenant_id, id) VALUES ($1, $2)`, [t.tenantId, r.id]);
      }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23505');
  });

  it('rejects deleting the extension row while the task exists', async () => {
    const r = await inTx(pool('app_rw'), ctx(), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    await expect(
      inTx(pool('app_worker'), { tenantId: t.tenantId, userId: t.system }, (c) =>
        c.query(`DELETE FROM app.test_dummy WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id]),
      ),
    ).rejects.toSatisfy((e) => pgConstraint(e) === 'task_extension_required');
  });

  it('cascades the extension row when the task itself is purged', async () => {
    const r = await inTx(pool('app_rw'), ctx(), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    await inTx(pool('app_worker'), { tenantId: t.tenantId, userId: t.system }, async (c) => {
      await c.query(`DELETE FROM app.task WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id]);
      const left = await c.query(`SELECT 1 FROM app.test_dummy WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id]);
      expect(left.rowCount).toBe(0);
    });
  });

  it('rejects changing a task class or key', async () => {
    const r = await inTx(pool('app_rw'), ctx(), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    await expect(
      inTx(pool('app_rw'), ctx(), (c) =>
        c.query(`UPDATE app.task SET sys_class_name = 'test_other' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id]),
      ),
    ).rejects.toSatisfy((e) => pgConstraint(e) === 'task_sys_class_name_immutable');
  });

  it('refuses to register an extension table that lacks the composite FK', async () => {
    const m = pool('app_migrator');
    await expect(
      inTx(m, null, async (c) => {
        await c.query(`CREATE TABLE app.bad_ext (tenant_id uuid NOT NULL, id uuid NOT NULL, sys_class_name text NOT NULL,
                         PRIMARY KEY (tenant_id, id), CHECK (sys_class_name = 'bad'))`);
        await c.query(`SELECT app.register_extension_table('app.bad_ext'::regclass)`);
      }),
    ).rejects.toThrow(/needs FK/);
  });
});
