import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { type DbRole, roleUrl } from './env';

const pools = new Map<DbRole, pg.Pool>();

export function pool(role: DbRole, max = 20): pg.Pool {
  let p = pools.get(role);
  if (!p) {
    p = new pg.Pool({ connectionString: roleUrl(role), max });
    pools.set(role, p);
  }
  return p;
}

export async function closePools(): Promise<void> {
  await Promise.all([...pools.values()].map((p) => p.end()));
  pools.clear();
}

export interface Ctx {
  tenantId: string;
  userId?: string;
  companyIds?: string[];
  groupIds?: string[];
  roles?: string[];
  requestId?: string;
}

const pgArray = (values: string[] | undefined): string => `{${(values ?? []).join(',')}}`;

export async function applyCtx(client: pg.PoolClient | pg.Client, ctx: Ctx): Promise<void> {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, true),
            set_config('app.user_id', $2, true),
            set_config('app.company_ids', $3, true),
            set_config('app.group_ids', $4, true),
            set_config('app.roles', $5, true),
            set_config('app.request_id', $6, true)`,
    [ctx.tenantId, ctx.userId ?? '', pgArray(ctx.companyIds), pgArray(ctx.groupIds), pgArray(ctx.roles), ctx.requestId ?? ''],
  );
}

/** Runs fn in one transaction with the request context set via SET LOCAL. */
export async function inTx<T>(p: pg.Pool, ctx: Ctx | null, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    if (ctx) await applyCtx(client, ctx);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface TenantFixture {
  tenantId: string;
  companyA: string;
  companyB: string;
  alice: string; // company A user
  bob: string; // company A user
  carol: string; // company B user
  system: string; // worker identity
  groupOps: string;
  groupFinance: string;
}

/** Creates a tenant with two companies, three users and two groups (as the owner). */
export async function createTenant(label = 'acme'): Promise<TenantFixture> {
  const slug = `${label}-${randomUUID().slice(0, 8)}`;
  const m = pool('app_migrator', 5);
  const { rows } = await m.query<{ id: string }>(`INSERT INTO app.tenant (slug, name) VALUES ($1, $2) RETURNING id`, [
    slug,
    `Tenant ${slug}`,
  ]);
  const tenantId = rows[0]!.id;
  const company = async (code: string) =>
    (
      await m.query<{ id: string }>(
        `INSERT INTO app.company (tenant_id, code, name) VALUES ($1, $2, $2) RETURNING id`,
        [tenantId, code],
      )
    ).rows[0]!.id;
  const user = async (name: string, isSystem = false) =>
    (
      await m.query<{ id: string }>(
        `INSERT INTO app.app_user (tenant_id, external_id, email, display_name, is_system)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [tenantId, `${name}-${randomUUID()}`, `${name}@${slug}.example`, name, isSystem],
      )
    ).rows[0]!.id;
  const group = async (name: string) =>
    (
      await m.query<{ id: string }>(`INSERT INTO app.app_group (tenant_id, name) VALUES ($1, $2) RETURNING id`, [
        tenantId,
        name,
      ])
    ).rows[0]!.id;
  return {
    tenantId,
    companyA: await company('A'),
    companyB: await company('B'),
    alice: await user('alice'),
    bob: await user('bob'),
    carol: await user('carol'),
    system: await user('system', true),
    groupOps: await group('Operations'),
    groupFinance: await group('Finance'),
  };
}

export function userCtx(t: TenantFixture, userId: string, over: Partial<Ctx> = {}): Ctx {
  const companyIds = userId === t.carol ? [t.companyB] : [t.companyA];
  return { tenantId: t.tenantId, userId, companyIds, ...over };
}

export interface NewTask {
  sysClassName?: string;
  extensionTable?: string;
  companyId: string;
  openedBy: string;
  state?: string;
  parentId?: string | null;
  assignedTo?: string | null;
  assignmentGroupId?: string | null;
  shortDescription?: string;
  priority?: number;
}

/** Inserts a task and its extension row in the caller's transaction. */
export async function insertTask(c: pg.PoolClient, tenantId: string, t: NewTask): Promise<{ id: string; number: string | null }> {
  const cls = t.sysClassName ?? 'test_dummy';
  const { rows } = await c.query<{ id: string; number: string | null }>(
    `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, parent_id, assigned_to,
                           assignment_group_id, short_description, priority)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, number`,
    [
      tenantId,
      t.companyId,
      cls,
      t.openedBy,
      t.state ?? 'open',
      t.parentId ?? null,
      t.assignedTo ?? null,
      t.assignmentGroupId ?? null,
      t.shortDescription ?? 'Test task',
      t.priority ?? 4,
    ],
  );
  const row = rows[0]!;
  const ext = t.extensionTable ?? `app.${cls}`;
  await c.query(`INSERT INTO ${ext} (tenant_id, id) VALUES ($1, $2)`, [tenantId, row.id]);
  return row;
}

export function pgCode(err: unknown): string | undefined {
  return (err as { code?: string }).code;
}
export function pgConstraint(err: unknown): string | undefined {
  return (err as { constraint?: string }).constraint;
}
