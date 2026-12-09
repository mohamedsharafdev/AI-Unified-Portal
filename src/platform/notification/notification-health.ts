import type { PoolClient } from 'pg';

export interface DeliveryFailure {
  id: string;
  channel: string;
  status: string;
  error: string | null;
  attempts: number;
  recipientName: string;
  templateName: string;
  taskNumber: string | null;
  createdAt: string;
}

/**
 * Delivery health over the last `days`: messages by status, and the latest failures
 * (failed: will retry; dead: gave up). Tenant-wide: call inside a read-only worker transaction.
 */
export async function notificationHealth(tx: PoolClient, tenantId: string, days: number): Promise<{ byStatus: Record<string, number>; failures: DeliveryFailure[] }> {
  const counts = await tx.query<{ status: string; n: string }>(
    `SELECT status, count(*) AS n FROM app.notification_message
      WHERE tenant_id = $1 AND created_at > now() - make_interval(days => $2) GROUP BY status`,
    [tenantId, days],
  );
  const failed = await tx.query(
    `SELECT m.id, m.channel, m.status, m.last_error, m.attempts, m.created_at, u.display_name AS recipient_name, t.name AS template_name, k.number AS task_number
       FROM app.notification_message m
       JOIN app.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.recipient_id
       JOIN app.notification_template t ON t.tenant_id = m.tenant_id AND t.id = m.template_id
       LEFT JOIN app.task k ON k.tenant_id = m.tenant_id AND k.id = m.task_id
      WHERE m.tenant_id = $1 AND m.status IN ('failed', 'dead') AND m.created_at > now() - make_interval(days => $2)
      ORDER BY m.created_at DESC LIMIT 10`,
    [tenantId, days],
  );
  return {
    byStatus: Object.fromEntries(counts.rows.map((r) => [r.status, Number(r.n)])),
    failures: failed.rows.map((r) => ({
      id: r.id,
      channel: r.channel,
      status: r.status,
      error: r.last_error,
      attempts: r.attempts,
      recipientName: r.recipient_name,
      templateName: r.template_name,
      taskNumber: r.task_number,
      createdAt: r.created_at.toISOString(),
    })),
  };
}
