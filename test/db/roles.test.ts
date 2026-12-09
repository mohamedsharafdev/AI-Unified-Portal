import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createTenant, inTx, insertTask, pgCode, pool, type TenantFixture, userCtx } from '../support/db';

describe('database roles and row metadata', () => {
  let t: TenantFixture;
  beforeAll(async () => {
    t = await createTenant('roles');
  });
  afterAll(closePools);

  it('runs no runtime role as superuser or with BYPASSRLS', async () => {
    const { rows } = await pool('app_migrator').query(
      `SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles
        WHERE rolname IN ('app_migrator','app_rw','app_worker','app_ro','app_audit') ORDER BY rolname`,
    );
    expect(rows).toHaveLength(5);
    for (const r of rows) {
      expect(r).toMatchObject({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });
    }
  });

  it('denies DDL to runtime roles', async () => {
    for (const role of ['app_rw', 'app_worker', 'app_ro'] as const) {
      await expect(pool(role).query(`CREATE TABLE app.evil (id int)`)).rejects.toSatisfy((e) => ['42501', '25006'].includes(pgCode(e)!));
      await expect(pool(role).query(`CREATE TABLE public.evil (id int)`)).rejects.toSatisfy((e) => ['42501', '25006'].includes(pgCode(e)!));
      await expect(pool(role).query(`ALTER TABLE app.task DISABLE ROW LEVEL SECURITY`)).rejects.toSatisfy(
        (e) => ['42501', '25006'].includes(pgCode(e)!),
      );
    }
  });

  it('denies hard delete of tasks to the API role', async () => {
    const r = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    await expect(
      inTx(pool('app_rw'), userCtx(t, t.alice), (c) => c.query(`DELETE FROM app.task WHERE id = $1`, [r.id])),
    ).rejects.toSatisfy((e) => pgCode(e) === '42501');
  });

  it('grants no function in schema app to PUBLIC', async () => {
    const { rows } = await pool('app_migrator').query(
      `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND has_function_privilege('public', p.oid, 'EXECUTE')`,
    );
    expect(rows).toEqual([]);
  });

  it('denies writes to the class registry at runtime', async () => {
    await expect(pool('app_rw').query(`UPDATE app.class_registry SET active = false`)).rejects.toSatisfy((e) => pgCode(e) === '42501');
  });

  it('owns timestamps and version in the database (optimistic locking)', async () => {
    const r = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    const res = await inTx(pool('app_rw'), userCtx(t, t.alice), async (c) => {
      const stale = await c.query(`UPDATE app.task SET priority = 3 WHERE tenant_id = $1 AND id = $2 AND version = 7`, [t.tenantId, r.id]);
      // A client that tries to keep the old version still gets an incremented one.
      const ok = await c.query(
        `UPDATE app.task SET priority = 3, version = 1, updated_at = '2000-01-01'
          WHERE tenant_id = $1 AND id = $2 AND version = 1 RETURNING version, updated_at`,
        [t.tenantId, r.id],
      );
      return { stale: stale.rowCount, row: ok.rows[0] };
    });
    expect(res.stale).toBe(0);
    expect(res.row.version).toBe(2);
    expect(new Date(res.row.updated_at).getFullYear()).toBeGreaterThan(2000);
    await expect(
      inTx(pool('app_rw'), userCtx(t, t.alice), (c) =>
        c.query(`UPDATE app.task SET created_at = '2000-01-01' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id]),
      ),
    ).rejects.toThrow(/immutable/);
  });

  it('sets closed_at on terminal states and clears it on reopen', async () => {
    const r = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice }));
    const closed = await inTx(pool('app_rw'), userCtx(t, t.alice), async (c) =>
      (await c.query(`UPDATE app.task SET state = 'closed' WHERE tenant_id = $1 AND id = $2 RETURNING closed_at`, [t.tenantId, r.id])).rows[0],
    );
    expect(closed.closed_at).not.toBeNull();
    const reopened = await inTx(pool('app_rw'), userCtx(t, t.alice), async (c) =>
      (await c.query(`UPDATE app.task SET state = 'open' WHERE tenant_id = $1 AND id = $2 RETURNING closed_at`, [t.tenantId, r.id])).rows[0],
    );
    expect(reopened.closed_at).toBeNull();
  });

  it('generates time-ordered UUID v7 ids', async () => {
    const { rows } = await pool('app_rw').query(`SELECT app.uuid_v7()::text AS a, app.uuid_v7()::text AS b`);
    expect(rows[0].a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const ts = parseInt(rows[0].a.replace(/-/g, '').slice(0, 12), 16);
    expect(Math.abs(ts - Date.now())).toBeLessThan(60_000);
  });
  it('keeps hot-path helper functions inlinable (no SET clause, not SECURITY DEFINER)', async () => {
    const { rows } = await pool('app_migrator').query(
      `SELECT p.proname, p.proconfig, p.prosecdef FROM pg_proc p
        WHERE p.pronamespace = 'app'::regnamespace AND p.proname IN ('uuid_v7', 'task_is_late') ORDER BY 1`,
    );
    expect(rows).toEqual([
      { proname: 'task_is_late', proconfig: null, prosecdef: false },
      { proname: 'uuid_v7', proconfig: null, prosecdef: false },
    ]);
  });
  it('keeps uuid_v7() usable in parallel plans (regression: SET clause made it fail in parallel mode)', async () => {
    const c = await pool('app_migrator').connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL debug_parallel_query = on`);
      await c.query(`SET LOCAL parallel_setup_cost = 0`);
      await c.query(`SET LOCAL min_parallel_table_scan_size = 0`);
      const { rows } = await c.query(`SELECT count(DISTINCT app.uuid_v7())::int AS n FROM generate_series(1, 1000)`);
      expect(rows[0].n).toBe(1000);
      await c.query(`CREATE TEMP TABLE uuid_parallel AS SELECT app.uuid_v7() AS id FROM app.task_state`);
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
    // A volatile function with a SET clause cannot run in parallel mode: none may claim PARALLEL SAFE.
    const bad = await pool('app_migrator').query(
      `SELECT p.oid::regprocedure::text AS f FROM pg_proc p
        WHERE p.pronamespace = 'app'::regnamespace AND p.proparallel = 's' AND p.provolatile = 'v' AND p.proconfig IS NOT NULL`,
    );
    expect(bad.rows).toEqual([]);
  });
});
