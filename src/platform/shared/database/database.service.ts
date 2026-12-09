import { readFileSync } from 'node:fs';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { type DbContext, runInScope } from './request-context';

export type PoolName = 'rw' | 'worker';

const pgArray = (v: readonly string[] | undefined): string => `{${(v ?? []).join(',')}}`;

/**
 * Owns the connection pools and the only way to open a transaction. Every
 * transaction sets the RLS context with set_config(..., is_local => true),
 * which is the function form of SET LOCAL and safe with PgBouncer transaction mode.
 */
@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pools = new Map<PoolName, pg.Pool>();

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  pool(name: PoolName): pg.Pool {
    let p = this.pools.get(name);
    if (!p) {
      const ssl =
        this.config.DATABASE_SSL_MODE === 'verify-full'
          ? {
              rejectUnauthorized: true,
              ca: this.config.DATABASE_SSL_CA_FILE ? readFileSync(this.config.DATABASE_SSL_CA_FILE, 'utf8') : undefined,
            }
          : false;
      p = new pg.Pool({
        connectionString: name === 'rw' ? this.config.DATABASE_URL_RW : this.config.DATABASE_URL_WORKER,
        max: this.config.DATABASE_POOL_MAX,
        ssl,
        application_name: `unified-portal-${name}`,
      });
      p.on('error', (err) => this.logger.error(`idle client error on ${name} pool: ${err.message}`));
      this.pools.set(name, p);
    }
    return p;
  }

  static async applyContext(client: pg.PoolClient, ctx: DbContext): Promise<void> {
    await client.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true),
              set_config('app.company_ids', $3, true), set_config('app.group_ids', $4, true),
              set_config('app.roles', $5, true), set_config('app.request_id', $6, true)`,
      [ctx.tenantId, ctx.userId ?? '', pgArray(ctx.companyIds), pgArray(ctx.groupIds), pgArray(ctx.roles), ctx.requestId ?? ''],
    );
  }

  /** Runs fn inside one transaction with the RLS context set; fn can use currentTx(). */
  async transaction<T>(poolName: PoolName, ctx: DbContext, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool(poolName).connect();
    let released = false;
    try {
      await client.query('BEGIN');
      await DatabaseService.applyContext(client, ctx);
      const result = await runInScope({ ctx, client }, () => fn(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        // A broken connection must not go back to the pool.
        client.release(rollbackErr as Error);
        released = true;
      }
      throw err;
    } finally {
      if (!released) client.release();
    }
  }

  /**
   * Tenant-wide figures for admin dashboards and reports: a read-only worker transaction
   * (RLS still isolates the tenant). Callers check who may read before calling.
   */
  async readTenantWide<T>(tenantId: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    return this.transaction('worker', { tenantId }, async (client) => {
      await client.query('SET LOCAL transaction_read_only = on');
      return fn(client);
    });
  }

  /** A query outside any tenant context; only for SECURITY DEFINER lookups and health checks. */
  async query<R extends pg.QueryResultRow>(poolName: PoolName, sql: string, params: unknown[] = []): Promise<pg.QueryResult<R>> {
    return this.pool(poolName).query<R>(sql, params);
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([...this.pools.values()].map((p) => p.end()));
    this.pools.clear();
  }
}
