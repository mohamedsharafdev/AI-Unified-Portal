import { Injectable } from '@nestjs/common';
import { notificationHealth } from '../notification/public-api';
import { DirectorySyncService, directoryHealth } from '../people/public-api';
import { DatabaseService } from '../shared/database/database.service';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { forbidden, notFound } from '../shared/errors/domain-error';
import { overdueTasks } from '../sla/public-api';
import { ReportRegistry } from './report-registry';

/**
 * The admin side of the Studio: the dashboard (directory sync, integration errors,
 * overdue requests), each module's report and a person's activity log. Tenant-wide
 * Studio admins and auditors only; figures are read in a read-only worker transaction.
 */
@Injectable()
export class InsightsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly reports: ReportRegistry,
    private readonly directory: DirectorySyncService,
  ) {}

  async dashboard() {
    await this.requireReader();
    const { tenantId } = currentDbContext();
    return this.db.readTenantWide(tenantId, async (tx) => {
      // One connection: the queries run one after another.
      const dir = await directoryHealth(tx, tenantId);
      const notifications = await notificationHealth(tx, tenantId, 7);
      const overdue = await overdueTasks(tx, tenantId, 10);
      const counts = (
          await tx.query<{ open: string; opened_7d: string; closed_7d: string; people: string; disabled: string }>(
            `SELECT (SELECT count(*) FROM app.task WHERE tenant_id = $1 AND parent_id IS NULL AND state <> 'draft' AND closed_at IS NULL AND deleted_at IS NULL) AS open,
                    (SELECT count(*) FROM app.task WHERE tenant_id = $1 AND parent_id IS NULL AND deleted_at IS NULL AND state <> 'draft' AND created_at > now() - interval '7 days') AS opened_7d,
                    (SELECT count(*) FROM app.task WHERE tenant_id = $1 AND parent_id IS NULL AND deleted_at IS NULL AND closed_at > now() - interval '7 days') AS closed_7d,
                    (SELECT count(*) FROM app.app_user WHERE tenant_id = $1 AND active AND NOT is_system) AS people,
                    (SELECT count(*) FROM app.app_user WHERE tenant_id = $1 AND NOT active AND NOT is_system) AS disabled`,
            [tenantId],
          )
        ).rows[0]!;
      return {
        directory: { connected: this.directory.configured(), ...dir },
        notifications: { days: 7, ...notifications },
        overdue,
        requests: { open: Number(counts.open), opened7d: Number(counts.opened_7d), closed7d: Number(counts.closed_7d) },
        people: { active: Number(counts.people), disabled: Number(counts.disabled) },
        reports: this.reports.apps(),
      };
    });
  }

  async report(appCode: string, days: number) {
    await this.requireReader();
    const provider = this.reports.get(appCode);
    if (!provider) throw notFound('Report');
    const span = [7, 30, 90, 365].includes(days) ? days : 30;
    const since = new Date(Date.now() - span * 86_400_000);
    const { tenantId } = currentDbContext();
    const result = await this.db.readTenantWide(tenantId, (tx) => provider.run(tx, tenantId, since));
    return { appCode, title: provider.title, days: span, since: since.toISOString(), columns: provider.columns, ...result };
  }

  /** The requests behind a module report, with their form answers (Excel and Word export). */
  async requests(appCode: string, days: number) {
    await this.requireReader();
    const provider = this.reports.get(appCode);
    if (!provider?.requests) throw notFound('Report');
    const span = [7, 30, 90, 365].includes(days) ? days : 30;
    const since = new Date(Date.now() - span * 86_400_000);
    const { tenantId } = currentDbContext();
    const result = await this.db.readTenantWide(tenantId, (tx) => provider.requests!(tx, tenantId, since, 5000));
    return { appCode, days: span, since: since.toISOString(), ...result };
  }

  /** The reports page at a glance: figures and chart series for one module, this period against the one before. */
  async overview(appCode: string, days: number) {
    await this.requireReader();
    const provider = this.reports.get(appCode);
    if (!provider?.overview) throw notFound('Report');
    const span = [7, 30, 90, 365].includes(days) ? days : 30;
    const since = new Date(Date.now() - span * 86_400_000);
    const before = new Date(since.getTime() - span * 86_400_000);
    const { tenantId } = currentDbContext();
    const result = await this.db.readTenantWide(tenantId, (tx) => provider.overview!(tx, tenantId, since, before));
    return { appCode, title: provider.title, days: span, since: since.toISOString(), ...result };
  }

  /** What a person did: changes they made and their approval decisions, newest first (keyset by time). */
  async activity(userId: string, before?: string, limit = 50) {
    await this.requireReader();
    const at = before && !Number.isNaN(Date.parse(before)) ? new Date(before) : new Date();
    const { rows } = await currentTx().query<{
      occurred_at: Date;
      kind: string;
      table_name: string;
      action: string;
      row_id: string | null;
      changed_fields: string[] | null;
      summary: Record<string, unknown>;
    }>(`SELECT * FROM app.user_activity($1, $2, $3)`, [userId, at, Math.min(Math.max(limit, 1), 200)]);
    const items = rows.map((r) => ({
      at: r.occurred_at.toISOString(),
      kind: r.kind,
      table: r.table_name,
      action: r.action,
      rowId: r.row_id,
      changedFields: r.changed_fields ?? [],
      summary: r.summary,
    }));
    return { items, next: items.length === limit ? items[items.length - 1]!.at : null };
  }

  private async requireReader(): Promise<void> {
    const { rows } = await currentTx().query<{ ok: boolean }>('SELECT app.ctx_is_insights_reader() AS ok');
    if (!rows[0]?.ok) throw forbidden('insights_reader_required', 'Only tenant-wide Studio admins and auditors see the dashboard and reports');
  }
}
