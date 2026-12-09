import type { PoolClient } from 'pg';

export interface DirectoryRunSummary {
  status: string;
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
  counts: Record<string, number>;
  error: string | null;
}

/** The latest directory sync run and the last successful one. Tenant-wide: call inside a read-only worker transaction. */
export async function directoryHealth(tx: PoolClient, tenantId: string): Promise<{ last: DirectoryRunSummary | null; lastSuccessAt: string | null; failedLast7Days: number }> {
  const { rows } = await tx.query(
    `SELECT status, trigger, started_at, finished_at, counts, error FROM app.directory_sync_run WHERE tenant_id = $1 ORDER BY started_at DESC LIMIT 1`,
    [tenantId],
  );
  const ok = await tx.query<{ at: Date | null; failed: string }>(
    `SELECT max(finished_at) FILTER (WHERE status = 'succeeded') AS at,
            count(*) FILTER (WHERE status = 'failed' AND started_at > now() - interval '7 days') AS failed
       FROM app.directory_sync_run WHERE tenant_id = $1`,
    [tenantId],
  );
  const r = rows[0];
  return {
    last: r
      ? { status: r.status, trigger: r.trigger, startedAt: r.started_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null, counts: r.counts ?? {}, error: r.error }
      : null,
    lastSuccessAt: ok.rows[0]?.at?.toISOString() ?? null,
    failedLast7Days: Number(ok.rows[0]?.failed ?? 0),
  };
}
