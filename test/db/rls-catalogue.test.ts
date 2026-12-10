import { afterAll, describe, expect, it } from 'vitest';
import { closePools, pool } from '../support/db';

/**
 * Catalogue-wide RLS check: a new table cannot ship without tenant isolation.
 * Runs against the fully migrated test database (including test-only tables).
 */
describe('RLS catalogue', () => {
  afterAll(closePools);
  const m = () => pool('app_migrator');
  const RUNTIME = ['app_rw', 'app_worker', 'app_ro'];
  /** Global, tenant-less tables: lookups and the class registry. Runtime roles may only read them. */
  const GLOBAL = ['class_registry', 'task_state', 'task_priority', 'app_registry', 'studio_role'];
  /** Tenant tables reached only through SECURITY DEFINER functions: no runtime grants at all. */
  const FUNCTION_ONLY = ['number_sequence'];

  // Isolation holds when a RESTRICTIVE tenant policy exists, or when every policy
  // on the table checks the tenant itself (the Phase 0 infrastructure tables).
  // sys_audit's auditor policy is the one documented cross-tenant read (app_audit only).
  it('every tenant table has RLS and tenant isolation on every policy', async () => {
    const { rows } = await m().query<{ table: string; rls: boolean; isolation: boolean }>(`
      SELECT c.relname AS table, c.relrowsecurity AS rls,
             EXISTS (SELECT 1 FROM pg_policy p
                      WHERE p.polrelid = c.oid AND NOT p.polpermissive
                        AND pg_get_expr(p.polqual, p.polrelid) LIKE '%tenant_id = ( SELECT app.ctx_tenant()%')
             OR (EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
                 AND NOT EXISTS (SELECT 1 FROM pg_policy p
                                  WHERE p.polrelid = c.oid
                                    AND ((p.polqual IS NOT NULL AND pg_get_expr(p.polqual, p.polrelid) NOT LIKE '%tenant_id = ( SELECT app.ctx_tenant()%')
                                      OR (p.polwithcheck IS NOT NULL AND pg_get_expr(p.polwithcheck, p.polrelid) NOT LIKE '%tenant_id = ( SELECT app.ctx_tenant()%')
                                      OR (p.polqual IS NULL AND p.polwithcheck IS NULL)))) AS isolation
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
         AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
         AND c.relname <> ALL ($1)
       ORDER BY 1`, [FUNCTION_ONLY]);
    expect(rows.length).toBeGreaterThan(30);
    expect(rows.filter((r) => !r.rls || !r.isolation).map((r) => r.table)).toEqual([]);
  });

  it('tables without RLS are only the known global lookups and function-only tables', async () => {
    const { rows } = await m().query<{ table: string }>(`
      SELECT c.relname AS table FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p') AND NOT c.relispartition AND NOT c.relrowsecurity ORDER BY 1`);
    expect(rows.map((r) => r.table).sort()).toEqual([...GLOBAL, ...FUNCTION_ONLY].sort());
  });

  it('runtime roles can only read global tables and cannot touch function-only tables or partitions directly', async () => {
    const { rows } = await m().query<{ table: string; role: string; priv: string }>(`
      SELECT c.relname AS table, r.role, p.priv
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN unnest($1::text[]) AS r(role)
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p(priv)
       WHERE n.nspname = 'app' AND c.relkind = 'r'
         AND (c.relname = ANY ($2) OR c.relname = ANY ($3) OR c.relispartition)
         AND has_table_privilege(r.role, c.oid, p.priv)
         AND NOT (c.relname = ANY ($2) AND p.priv = 'SELECT')
       ORDER BY 1, 2, 3`, [RUNTIME, GLOBAL, FUNCTION_ONLY]);
    expect(rows).toEqual([]);
  });

  it('no table is FORCE RLS-less for the owner by accident: runtime roles never own tables', async () => {
    const { rows } = await m().query(`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) <> 'app_migrator'`);
    expect(rows).toEqual([]);
  });
});
