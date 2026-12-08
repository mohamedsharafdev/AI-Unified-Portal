import { AsyncLocalStorage } from 'node:async_hooks';
import type { PoolClient } from 'pg';

/** Values that become SET LOCAL app.* inside each transaction and drive RLS. */
export interface DbContext {
  tenantId: string;
  /** Empty for system work (workers). */
  userId?: string;
  companyIds?: readonly string[];
  groupIds?: readonly string[];
  roles?: readonly string[];
  requestId?: string;
}

interface Scope {
  ctx: DbContext;
  client: PoolClient;
}

const storage = new AsyncLocalStorage<Scope>();

export function runInScope<T>(scope: Scope, fn: () => Promise<T>): Promise<T> {
  return storage.run(scope, fn);
}

/** The transaction of the current request or job. Throws outside one. */
export function currentTx(): PoolClient {
  const s = storage.getStore();
  if (!s) throw new Error('No database transaction in scope');
  return s.client;
}

export function currentDbContext(): DbContext {
  const s = storage.getStore();
  if (!s) throw new Error('No database transaction in scope');
  return s.ctx;
}

export function hasScope(): boolean {
  return storage.getStore() !== undefined;
}
