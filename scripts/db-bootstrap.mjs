#!/usr/bin/env node
// Bootstraps roles and the application database. Run with an admin connection:
//   ADMIN_DATABASE_URL=postgres://postgres@host/postgres \
//   APP_DB_NAME=portal APP_MIGRATOR_PASSWORD=... APP_RW_PASSWORD=... \
//   APP_WORKER_PASSWORD=... APP_RO_PASSWORD=... APP_AUDIT_PASSWORD=... \
//   node scripts/db-bootstrap.mjs
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const required = (name) => {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing environment variable ${name}`);
    process.exit(2);
  }
  return v;
};

const adminUrl = required('ADMIN_DATABASE_URL');
const dbName = required('APP_DB_NAME');
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(dbName)) {
  console.error('APP_DB_NAME must be a lower-case identifier');
  process.exit(2);
}
const settings = {
  'bootstrap.migrator_password': required('APP_MIGRATOR_PASSWORD'),
  'bootstrap.rw_password': required('APP_RW_PASSWORD'),
  'bootstrap.worker_password': required('APP_WORKER_PASSWORD'),
  'bootstrap.ro_password': required('APP_RO_PASSWORD'),
  'bootstrap.audit_password': required('APP_AUDIT_PASSWORD'),
};

async function run() {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    for (const [k, v] of Object.entries(settings)) {
      await admin.query('SELECT set_config($1, $2, false)', [k, v]);
    }
    await admin.query(await readFile(path.join(here, '../db/bootstrap/roles.sql'), 'utf8'));
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (exists.rowCount === 0) {
      await admin.query(`CREATE DATABASE "${dbName}" OWNER app_migrator ENCODING 'UTF8' TEMPLATE template0`);
    }
  } finally {
    await admin.end();
  }

  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  try {
    await db.query(await readFile(path.join(here, '../db/bootstrap/database.sql'), 'utf8'));
  } finally {
    await db.end();
  }
  console.log(`Bootstrap complete for database ${dbName}`);
}

run().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
