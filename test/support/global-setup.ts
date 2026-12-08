import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { runner } from 'node-pg-migrate';
import { adminUrlFor, ROLE_PASSWORDS, roleUrl, TEST_DB_NAME } from './env';

const root = path.resolve(__dirname, '../..');

// Builds a fresh test database exactly the way a real environment is built:
// bootstrap (roles + database) -> migrations as app_migrator -> test-only classes.
export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrlFor('postgres') });
  await admin.connect();
  try {
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [TEST_DB_NAME],
    );
    await admin.query(`DROP DATABASE IF EXISTS "${TEST_DB_NAME}"`);
  } finally {
    await admin.end();
  }

  execFileSync(process.execPath, [path.join(root, 'scripts/db-bootstrap.mjs')], {
    stdio: 'inherit',
    env: {
      ...process.env,
      ADMIN_DATABASE_URL: adminUrlFor('postgres'),
      APP_DB_NAME: TEST_DB_NAME,
      APP_MIGRATOR_PASSWORD: ROLE_PASSWORDS.app_migrator,
      APP_RW_PASSWORD: ROLE_PASSWORDS.app_rw,
      APP_WORKER_PASSWORD: ROLE_PASSWORDS.app_worker,
      APP_RO_PASSWORD: ROLE_PASSWORDS.app_ro,
      APP_AUDIT_PASSWORD: ROLE_PASSWORDS.app_audit,
    },
  });

  await runner({
    databaseUrl: roleUrl('app_migrator'),
    dir: path.join(root, 'db/migrations'),
    direction: 'up',
    migrationsTable: 'pgmigrations',
    count: Infinity,
    checkOrder: true,
    log: () => undefined,
  });

  const migrator = new pg.Client({ connectionString: roleUrl('app_migrator') });
  await migrator.connect();
  try {
    await migrator.query(await readFile(path.join(root, 'db/test-migrations/test_dummy.sql'), 'utf8'));
  } finally {
    await migrator.end();
  }
}
