import type { ReportFormField, ReportProvider, ReportRequest } from '../../platform/insights/public-api';

const COLUMNS: ReportProvider['columns'] = [
  { key: 'submitted', label: { en: 'Submitted', ar: 'المقدمة' }, unit: 'count' },
  { key: 'open', label: { en: 'Still open', ar: 'مفتوحة' }, unit: 'count' },
  { key: 'approved', label: { en: 'Approved', ar: 'موافق عليها' }, unit: 'count' },
  { key: 'rejected', label: { en: 'Rejected', ar: 'مرفوضة' }, unit: 'count' },
  { key: 'returned', label: { en: 'Returned at least once', ar: 'أعيدت مرة على الأقل' }, unit: 'count' },
  { key: 'overdue', label: { en: 'Overdue now', ar: 'متأخرة الآن' }, unit: 'count' },
  { key: 'onTime', label: { en: 'Closed on time', ar: 'أغلقت في الوقت' }, unit: 'percent' },
  { key: 'avgHours', label: { en: 'Average time to close', ar: 'متوسط مدة الإغلاق' }, unit: 'hours' },
];

interface Row {
  code: string;
  name: string;
  name_ar: string | null;
  submitted: string;
  open: string;
  approved: string;
  rejected: string;
  returned: string;
  overdue: string;
  closed: string;
  late_closed: string;
  avg_hours: string | null;
}

/**
 * Case Workflow's report: requests submitted in the period, by service. Reads its own
 * tables (workflow_case, case_task) and the common task table; the SLA state comes
 * from app.task_is_late() (SLA area) and service names from app.service_label() (catalog).
 */
export const caseWorkflowReport: ReportProvider = {
  appCode: 'cw',
  title: { en: 'Requests by service', ar: 'الطلبات حسب الخدمة' },
  columns: COLUMNS,
  async run(tx, tenantId, since) {
    const { rows } = await tx.query<Row>(
      `WITH r AS (
         SELECT c.service_id, c.outcome, t.closed_at, t.created_at,
                EXISTS (SELECT 1 FROM app.case_task k WHERE k.tenant_id = c.tenant_id AND k.case_id = c.id AND k.decision = 'returned') AS was_returned,
                app.task_is_late(c.tenant_id, c.id) AS late
           FROM app.workflow_case c JOIN app.task t ON t.tenant_id = c.tenant_id AND t.id = c.id
          WHERE c.tenant_id = $1 AND c.created_at >= $2 AND c.case_state <> 'draft' AND t.deleted_at IS NULL),
       g AS (
         SELECT r.service_id,
                count(*) AS submitted,
                count(*) FILTER (WHERE r.closed_at IS NULL) AS open,
                count(*) FILTER (WHERE r.outcome = 'approved') AS approved,
                count(*) FILTER (WHERE r.outcome = 'rejected') AS rejected,
                count(*) FILTER (WHERE r.was_returned) AS returned,
                count(*) FILTER (WHERE r.closed_at IS NULL AND r.late) AS overdue,
                count(*) FILTER (WHERE r.closed_at IS NOT NULL) AS closed,
                count(*) FILTER (WHERE r.closed_at IS NOT NULL AND r.late) AS late_closed,
                round((avg(extract(epoch FROM r.closed_at - r.created_at)) FILTER (WHERE r.closed_at IS NOT NULL) / 3600)::numeric, 1) AS avg_hours
           FROM r GROUP BY r.service_id)
       SELECT v.code, v.name, v.name_ar, g.submitted, g.open, g.approved, g.rejected, g.returned, g.overdue, g.closed, g.late_closed, g.avg_hours
         FROM g CROSS JOIN LATERAL app.service_label(g.service_id) v
        ORDER BY g.submitted DESC, v.name`,
      [tenantId, since],
    );
    const num = (s: string | null) => (s === null ? null : Number(s));
    const onTime = (closed: number, late: number) => (closed ? Math.round(((closed - late) / closed) * 100) : null);
    const out: { key: string; label: { en: string; ar?: string }; values: Record<string, number | null> }[] = rows.map((r) => ({
      key: r.code,
      label: { en: r.name, ar: r.name_ar ?? undefined },
      values: {
        submitted: num(r.submitted),
        open: num(r.open),
        approved: num(r.approved),
        rejected: num(r.rejected),
        returned: num(r.returned),
        overdue: num(r.overdue),
        onTime: onTime(Number(r.closed), Number(r.late_closed)),
        avgHours: num(r.avg_hours),
      },
    }));
    const sum = (k: string) => out.reduce((a, r) => a + (r.values[k] ?? 0), 0);
    const closed = rows.reduce((a, r) => a + Number(r.closed), 0);
    const late = rows.reduce((a, r) => a + Number(r.late_closed), 0);
    const hours = rows.reduce((a, r) => a + (r.avg_hours ? Number(r.avg_hours) * Number(r.closed) : 0), 0);
    return {
      rows: out,
      totals: {
        submitted: sum('submitted'),
        open: sum('open'),
        approved: sum('approved'),
        rejected: sum('rejected'),
        returned: sum('returned'),
        overdue: sum('overdue'),
        onTime: onTime(closed, late),
        avgHours: closed ? Math.round((hours / closed) * 10) / 10 : null,
      },
    };
  },
  async requests(tx, tenantId, since, limit) {
    const { rows } = await tx.query<{
      number: string;
      code: string;
      name: string;
      name_ar: string | null;
      requester: string;
      department: string | null;
      created_at: Date;
      case_state: string;
      outcome: string | null;
      current_stage: string | null;
      closed_at: Date | null;
      late: boolean;
      form_data: Record<string, unknown>;
      form_version_id: string;
    }>(
      `SELECT t.number, v.code, v.name, v.name_ar, u.display_name AS requester, nullif(u.profile->>'department', '') AS department,
              t.created_at, c.case_state, c.outcome, c.current_stage, t.closed_at,
              app.task_is_late(c.tenant_id, c.id) AS late, c.form_data, c.form_version_id
         FROM app.workflow_case c
         JOIN app.task t ON t.tenant_id = c.tenant_id AND t.id = c.id
         JOIN app.app_user u ON u.tenant_id = t.tenant_id AND u.id = t.opened_by
         CROSS JOIN LATERAL app.service_label(c.service_id) v
        WHERE c.tenant_id = $1 AND c.created_at >= $2 AND c.case_state <> 'draft' AND t.deleted_at IS NULL
        ORDER BY t.created_at DESC
        LIMIT $3`,
      [tenantId, since, limit + 1],
    );
    const truncated = rows.length > limit;
    const list = rows.slice(0, limit);
    // The fields of every form version used, merged by key (the newest label wins).
    const versions = [...new Set(list.map((r) => r.form_version_id))];
    const fields = new Map<string, ReportFormField>();
    if (versions.length) {
      const { rows: forms } = await tx.query<{ id: string; schema: { fields?: { key: string; type: string; label: { en: string; ar?: string }; options?: { value: string; label: { en: string; ar?: string } }[]; config?: { options?: { value: string; label: { en: string; ar?: string } }[] } }[] } }>(
        `SELECT id, schema FROM app.form_version WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY version_no`,
        [tenantId, versions],
      );
      const serviceOf = new Map(list.map((r) => [r.form_version_id, r.code]));
      for (const f of forms) {
        for (const x of f.schema.fields ?? []) {
          if (x.type === 'attachment' || x.type === 'section' || x.type === 'info') continue;
          const was = fields.get(x.key);
          const svc = serviceOf.get(f.id)!;
          fields.set(x.key, { key: x.key, label: x.label, type: x.type, services: [...new Set([...(was?.services ?? []), svc])], ...((x.options ?? x.config?.options) ? { options: x.options ?? x.config?.options } : {}) });
        }
      }
    }
    const out: ReportRequest[] = list.map((r) => ({
      number: r.number,
      service: r.code,
      serviceName: { en: r.name, ar: r.name_ar ?? undefined },
      requester: r.requester,
      department: r.department,
      submittedAt: r.created_at.toISOString(),
      state: r.case_state,
      outcome: r.outcome,
      stage: r.current_stage,
      closedAt: r.closed_at?.toISOString() ?? null,
      hoursToClose: r.closed_at ? Math.round(((r.closed_at.getTime() - r.created_at.getTime()) / 3_600_000) * 10) / 10 : null,
      overdue: !r.closed_at && r.late,
      values: Object.fromEntries(Object.entries(r.form_data).filter(([k]) => fields.has(k))),
    }));
    return { fields: [...fields.values()], rows: out, truncated };
  },
};
