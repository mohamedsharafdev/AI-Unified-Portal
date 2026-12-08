import { DatabaseService } from '../../src/platform/shared/database/database.service';
import type { DbContext } from '../../src/platform/shared/database/request-context';
import { loadConfig } from '../../src/platform/shared/config/config';
import { setTestEnv } from './app';
import { pool, type TenantFixture } from './db';

let db: DatabaseService | undefined;

/** The real DatabaseService, so engine code runs exactly as in the API and workers. */
export function database(): DatabaseService {
  if (!db) {
    setTestEnv();
    db = new DatabaseService(loadConfig());
  }
  return db;
}

export async function closeDatabase(): Promise<void> {
  await db?.onApplicationShutdown();
  db = undefined;
}

/** Runs fn as an API request of userId (company scope from the fixture). */
export function asUser<T>(t: TenantFixture, userId: string, fn: () => Promise<T>, over: Partial<DbContext> = {}): Promise<T> {
  const companyIds = userId === t.carol ? [t.companyB] : [t.companyA, t.companyB];
  return database().transaction('rw', { tenantId: t.tenantId, userId, companyIds, ...over }, fn);
}

/** Runs fn as a worker job in the tenant (no user). */
export function asWorker<T>(t: TenantFixture, fn: () => Promise<T>): Promise<T> {
  return database().transaction('worker', { tenantId: t.tenantId }, fn);
}

/** Adds users to a group and returns the extra user ids created. */
export async function addUsers(t: TenantFixture, names: string[]): Promise<Record<string, string>> {
  const m = pool('app_migrator');
  const out: Record<string, string> = {};
  for (const n of names) {
    const { rows } = await m.query<{ id: string }>(
      `INSERT INTO app.app_user (tenant_id, external_id, email, display_name) VALUES ($1, $2, $3, $4) RETURNING id`,
      [t.tenantId, `${n}-${Math.random()}`, `${n}@${t.tenantId.slice(0, 8)}.example`, n],
    );
    out[n] = rows[0]!.id;
  }
  return out;
}

export async function addToGroup(t: TenantFixture, groupId: string, userIds: string[]): Promise<void> {
  for (const u of userIds) {
    await pool('app_migrator').query(
      `INSERT INTO app.app_group_member (tenant_id, group_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [t.tenantId, groupId, u],
    );
  }
}

export async function lastEvents(taskId: string, prefix = ''): Promise<{ event_type: string; payload: Record<string, unknown> }[]> {
  const { rows } = await pool('app_migrator').query(
    `SELECT event_type, payload FROM app.outbox_event WHERE aggregate_id = $1 AND event_type LIKE $2 ORDER BY seq`,
    [taskId, `${prefix}%`],
  );
  return rows;
}
