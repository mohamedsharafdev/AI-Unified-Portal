import type { PoolClient } from 'pg';

export interface OverdueTask {
  taskId: string;
  number: string;
  title: string;
  sysClassName: string;
  /** 'stage' when an approval stage is late, 'task' when the whole request is. */
  scope: string;
  dueAt: string;
}

/**
 * Open tasks whose running SLA timer is past due, most overdue first (one row per task,
 * its earliest due timer). Tenant-wide: call inside a read-only worker transaction.
 */
export async function overdueTasks(tx: PoolClient, tenantId: string, limit: number): Promise<{ count: number; items: OverdueTask[] }> {
  const { rows } = await tx.query<{ task_id: string; number: string; short_description: string; sys_class_name: string; scope: string; due_at: Date; total: string }>(
    `WITH late AS (
       SELECT DISTINCT ON (s.task_id) s.task_id, s.scope, s.due_at
         FROM app.task_sla s
        WHERE s.tenant_id = $1 AND s.state = 'running' AND s.due_at < now()
        ORDER BY s.task_id, s.due_at)
     SELECT l.task_id, t.number, t.short_description, t.sys_class_name, l.scope, l.due_at, count(*) OVER () AS total
       FROM late l JOIN app.task t ON t.tenant_id = $1 AND t.id = l.task_id
      WHERE t.closed_at IS NULL AND t.deleted_at IS NULL
      ORDER BY l.due_at
      LIMIT $2`,
    [tenantId, limit],
  );
  return {
    count: Number(rows[0]?.total ?? 0),
    items: rows.map((r) => ({ taskId: r.task_id, number: r.number, title: r.short_description, sysClassName: r.sys_class_name, scope: r.scope, dueAt: r.due_at.toISOString() })),
  };
}
