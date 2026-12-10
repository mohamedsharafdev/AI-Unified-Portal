import type { ReportFormField, ReportOverview, ReportProvider, ReportRequest } from '../../platform/insights/public-api';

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
 * from app.task_is_late() (SLA area) and service names from app.service_label() and form fields from
 * app.form_version_schemas() (both catalog).
 */
const n = (s: string | number | null | undefined) => (s === null || s === undefined ? 0 : Number(s));
const hours = (s: string | number | null | undefined) => (s === null || s === undefined ? null : Math.round(Number(s) * 10) / 10);

/**
 * The reports page for Case Workflow: headline figures (this period against the one before),
 * requests per week, decision time by service against its limit, where requests wait now and
 * how they ended. Reads its own tables; deadlines come from the SLA area's functions
 * (task_is_late, task_limit_hours, step_deadline) and service names from the catalog's.
 */
async function overview(tx: Parameters<NonNullable<ReportProvider['overview']>>[0], tenantId: string, since: Date, before: Date): Promise<ReportOverview> {
  // One pass over the two periods' requests.
  const cases = `
    SELECT c.id, c.service_id, c.created_at, c.outcome, c.case_state, t.closed_at,
           (SELECT max(k.decided_at) FROM app.case_task k
             WHERE k.tenant_id = c.tenant_id AND k.case_id = c.id AND k.decision IS NOT NULL) AS decided_at,
           app.task_is_late(c.tenant_id, c.id) AS late,
           app.task_limit_hours(c.tenant_id, c.id) AS limit_hours
      FROM app.workflow_case c JOIN app.task t ON t.tenant_id = c.tenant_id AND t.id = c.id
     WHERE c.tenant_id = $1 AND c.created_at >= $3 AND c.case_state <> 'draft' AND t.deleted_at IS NULL`;
  const head = (
    await tx.query<Record<string, string | null>>(
      `WITH r AS (${cases}),
            d AS (SELECT r.*, extract(epoch FROM r.decided_at - r.created_at) / 3600 AS h FROM r WHERE r.outcome IN ('approved', 'rejected'))
       SELECT (SELECT count(*) FROM r WHERE created_at >= $2) AS submitted,
              (SELECT count(*) FROM r WHERE created_at < $2) AS submitted_before,
              (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY h) FROM d WHERE created_at >= $2) AS median,
              (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY h) FROM d WHERE created_at < $2) AS median_before,
              (SELECT count(*) FROM d WHERE created_at >= $2 AND limit_hours IS NOT NULL) AS with_limit,
              (SELECT count(*) FROM d WHERE created_at >= $2 AND limit_hours IS NOT NULL AND NOT late) AS in_limit,
              (SELECT count(*) FROM r WHERE created_at >= $2 AND outcome = 'approved') AS approved,
              (SELECT count(*) FROM r WHERE created_at >= $2 AND outcome = 'rejected') AS rejected,
              (SELECT count(*) FROM r WHERE created_at >= $2 AND case_state = 'returned') AS returned,
              (SELECT count(*) FROM r WHERE created_at >= $2 AND closed_at IS NULL AND case_state <> 'returned') AS open`,
      [tenantId, since, before],
    )
  ).rows[0]!;

  // Overdue now (whenever submitted), and the stage holding most of them.
  const late = (
    await tx.query<{ stage_name: string | null; count: string; total: string }>(
      `WITH o AS (
         SELECT c.id, (SELECT k.stage_name FROM app.case_task k
                        WHERE k.tenant_id = c.tenant_id AND k.case_id = c.id AND k.decision IS NULL
                        ORDER BY k.opened_at DESC LIMIT 1) AS stage_name
           FROM app.workflow_case c JOIN app.task t ON t.tenant_id = c.tenant_id AND t.id = c.id
          WHERE c.tenant_id = $1 AND t.closed_at IS NULL AND t.deleted_at IS NULL AND c.case_state <> 'draft'
            AND app.task_is_late(c.tenant_id, c.id))
       SELECT o.stage_name, count(*) AS count, (SELECT count(*) FROM o) AS total
         FROM o GROUP BY o.stage_name ORDER BY count(*) DESC, o.stage_name LIMIT 1`,
      [tenantId],
    )
  ).rows[0];

  const weeks = (
    await tx.query<{ start: Date; count: string; with_limit: string; in_limit: string }>(
      `SELECT w.start, count(c.id) AS count,
              count(c.id) FILTER (WHERE c.outcome IN ('approved', 'rejected') AND app.task_limit_hours(c.tenant_id, c.id) IS NOT NULL) AS with_limit,
              count(c.id) FILTER (WHERE c.outcome IN ('approved', 'rejected') AND app.task_limit_hours(c.tenant_id, c.id) IS NOT NULL
                                    AND NOT app.task_is_late(c.tenant_id, c.id)) AS in_limit
         FROM generate_series(date_trunc('week', now()) - interval '11 weeks', date_trunc('week', now()), interval '1 week') AS w(start)
         LEFT JOIN app.workflow_case c
           ON c.tenant_id = $1 AND c.case_state <> 'draft' AND c.created_at >= w.start AND c.created_at < w.start + interval '1 week'
        GROUP BY w.start ORDER BY w.start`,
      [tenantId],
    )
  ).rows;

  const services = (
    await tx.query<{ code: string; name: string; name_ar: string | null; median: string; limit_hours: string | null; decided: string }>(
      `WITH r AS (${cases}),
            g AS (SELECT r.service_id,
                         percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.decided_at - r.created_at) / 3600) AS median,
                         percentile_cont(0.5) WITHIN GROUP (ORDER BY r.limit_hours) AS limit_hours,
                         count(*) AS decided
                    FROM r WHERE r.created_at >= $2 AND r.outcome IN ('approved', 'rejected') AND r.decided_at IS NOT NULL
                   GROUP BY r.service_id)
       SELECT v.code, v.name, v.name_ar, g.median, g.limit_hours, g.decided
         FROM g CROSS JOIN LATERAL app.service_label(g.service_id) v
        ORDER BY g.median DESC, v.name LIMIT 8`,
      [tenantId, since, before],
    )
  ).rows;

  const waiting = (
    await tx.query<{ user_id: string; waiting: string; overdue: string; median: string }>(
      `SELECT a.user_id, count(*) AS waiting,
              count(*) FILTER (WHERE d.due_at < now()) AS overdue,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM now() - k.opened_at) / 3600) AS median
         FROM app.case_task k
         JOIN app.workflow_case c ON c.tenant_id = k.tenant_id AND c.id = k.case_id AND c.case_state = 'awaiting_approval'
        CROSS JOIN LATERAL unnest(k.assignees) AS a(user_id)
         LEFT JOIN LATERAL app.step_deadline(k.tenant_id, k.step_id) d ON true
        WHERE k.tenant_id = $1 AND k.decision IS NULL
        GROUP BY a.user_id ORDER BY count(*) DESC, count(*) FILTER (WHERE d.due_at < now()) DESC LIMIT 5`,
      [tenantId],
    )
  ).rows;

  const returned = (
    await tx.query<{ name: string; name_ar: string | null; count: string }>(
      `WITH g AS (SELECT c.service_id, count(*) AS count
                    FROM app.case_task k JOIN app.workflow_case c ON c.tenant_id = k.tenant_id AND c.id = k.case_id
                   WHERE k.tenant_id = $1 AND k.decision = 'returned' AND k.decided_at >= $2
                   GROUP BY c.service_id ORDER BY count(*) DESC LIMIT 1)
       SELECT v.name, v.name_ar, g.count FROM g CROSS JOIN LATERAL app.service_label(g.service_id) v`,
      [tenantId, since],
    )
  ).rows[0];

  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);
  return {
    submitted: n(head.submitted),
    submittedBefore: n(head.submitted_before),
    medianHours: hours(head.median),
    medianHoursBefore: hours(head.median_before),
    onTimePct: pct(n(head.in_limit), n(head.with_limit)),
    overdue: n(late?.total),
    overdueStage: late?.stage_name ? { label: { en: late.stage_name }, count: n(late.count) } : null,
    weeks: weeks.map((w) => ({ start: w.start.toISOString().slice(0, 10), count: n(w.count), onTimePct: pct(n(w.in_limit), n(w.with_limit)) })),
    services: services.map((r) => ({
      key: r.code,
      label: { en: r.name, ar: r.name_ar ?? undefined },
      medianHours: hours(r.median) ?? 0,
      limitHours: hours(r.limit_hours),
      decided: n(r.decided),
    })),
    waiting: waiting.map((w) => ({ userId: w.user_id, waiting: n(w.waiting), overdue: n(w.overdue), medianHours: hours(w.median) ?? 0 })),
    outcomes: { approved: n(head.approved), open: n(head.open), returned: n(head.returned), rejected: n(head.rejected) },
    mostReturned: returned ? { label: { en: returned.name, ar: returned.name_ar ?? undefined }, count: n(returned.count) } : null,
  };
}

export const caseWorkflowReport: ReportProvider = {
  appCode: 'cw',
  title: { en: 'Requests by service', ar: 'الطلبات حسب الخدمة' },
  columns: COLUMNS,
  overview,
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
        `SELECT id, schema FROM app.form_version_schemas($1::uuid[])`,
        [versions],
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
