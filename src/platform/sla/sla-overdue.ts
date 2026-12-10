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
 * Open requests whose request-level SLA timer is past due, most overdue first, and how
 * many there are. Tenant-wide: call inside a read-only worker transaction.
 * (Late approval stages show on the request itself; the dashboard counts requests.)
 */
export async function overdueTasks(tx: PoolClient, tenantId: string, limit: number): Promise<{ count: number; items: OverdueTask[] }> {
  const count = await tx.query<{ n: string }>(
    `SELECT count(*) AS n FROM app.task_sla s
      WHERE s.tenant_id = $1 AND s.state = 'running' AND s.scope = 'task' AND s.due_at < now()`,
    [tenantId],
  );
  const { rows } = await tx.query<{ task_id: string; number: string; short_description: string; sys_class_name: string; scope: string; due_at: Date }>(
    `SELECT s.task_id, t.number, t.short_description, t.sys_class_name, s.scope, s.due_at
       FROM app.task_sla s JOIN app.task t ON t.tenant_id = s.tenant_id AND t.id = s.task_id
      WHERE s.tenant_id = $1 AND s.state = 'running' AND s.scope = 'task' AND s.due_at < now()
        AND t.closed_at IS NULL AND t.deleted_at IS NULL
      ORDER BY s.due_at
      LIMIT $2`,
    [tenantId, limit],
  );
  return {
    count: Number(count.rows[0]?.n ?? 0),
    items: rows.map((r) => ({ taskId: r.task_id, number: r.number, title: r.short_description, sysClassName: r.sys_class_name, scope: r.scope, dueAt: r.due_at.toISOString() })),
  };
}
