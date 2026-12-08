#!/usr/bin/env node
// CI check: every migration must apply, roll back and re-apply cleanly, and
// the schema after the second "up" must equal the schema after the first.
//   DATABASE_URL=postgres://app_migrator:...@host/portal_ci node scripts/check-reversible.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import pg from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(2);
}
const base = {
  databaseUrl,
  dir: path.join(root, 'db/migrations'),
  migrationsTable: 'pgmigrations',
  checkOrder: true,
  log: () => undefined,
};

async function snapshot() {
  const c = new pg.Client({ connectionString: databaseUrl });
  await c.connect();
  try {
    const q = async (sql) => (await c.query(sql)).rows.map((r) => JSON.stringify(r)).join('\n');
    return [
      await q(`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
                WHERE table_schema = 'app' ORDER BY 1, 2`),
      await q(`SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS d FROM pg_constraint
                WHERE connamespace = 'app'::regnamespace ORDER BY 1, 2`),
      await q(`SELECT indexrelid::regclass::text AS i, pg_get_indexdef(indexrelid) AS d FROM pg_index
                WHERE indrelid::regclass::text LIKE 'app.%' ORDER BY 1`),
      await q(`SELECT tgrelid::regclass::text AS t, tgname FROM pg_trigger WHERE NOT tgisinternal
                AND tgrelid::regclass::text LIKE 'app.%' ORDER BY 1, 2`),
      await q(`SELECT schemaname, tablename, policyname, permissive, roles::text, cmd, qual, with_check FROM pg_policies
                WHERE schemaname = 'app' ORDER BY 2, 3`),
      await q(`SELECT p.oid::regprocedure::text AS f, md5(pg_get_functiondef(p.oid)) AS h, p.proacl::text AS acl FROM pg_proc p
                WHERE p.pronamespace = 'app'::regnamespace ORDER BY 1`),
      await q(`SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
                WHERE table_schema = 'app' ORDER BY 1, 2, 3`),
    ].join('\n---\n');
  } finally {
    await c.end();
  }
}

const strip = (s) => s.replace(/sys_audit_\d{6}/g, 'sys_audit_YYYYMM');

await runner({ ...base, direction: 'up', count: Infinity });
const first = strip(await snapshot());
await runner({ ...base, direction: 'down', count: Infinity });
const c = new pg.Client({ connectionString: databaseUrl });
await c.connect();
const leftovers = (await c.query(`SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = 'app'`)).rows[0].n;
await c.end();
if (leftovers !== 0) {
  console.error('Rolling back every migration left schema app behind');
  process.exit(1);
}
await runner({ ...base, direction: 'up', count: Infinity });
const second = strip(await snapshot());
if (first !== second) {
  const a = first.split('\n');
  const b = second.split('\n');
  const diff = a.filter((l) => !b.includes(l)).slice(0, 20);
  console.error('Schema differs after down/up:\n' + diff.join('\n'));
  process.exit(1);
}
console.log('Migrations are reversible: up, down and up again produce the same schema.');
