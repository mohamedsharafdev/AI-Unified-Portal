import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { caseWorkflowReport } from '../../src/modules/case-workflow/case-workflow.report';
import { WorkflowCaseHandler } from '../../src/modules/case-workflow/workflow-case.handler';
import { WorkflowCaseLifecycle } from '../../src/modules/case-workflow/workflow-case.lifecycle';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { CatalogService } from '../../src/platform/catalog/catalog.service';
import { DelegationService } from '../../src/platform/delegation/public-api';
import { InsightsService } from '../../src/platform/insights/insights.service';
import { ReportRegistry } from '../../src/platform/insights/report-registry';
import type { DirectorySyncService } from '../../src/platform/people/directory-sync.service';
import { FieldTypeRegistry } from '../../src/platform/renderer/field-types';
import { RendererService } from '../../src/platform/renderer/renderer.service';
import { BaseTaskService } from '../../src/platform/task/base-task.service';
import { TaskTypeRegistry } from '../../src/platform/task/task-type-registry';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { addUsers, asUser, closeDatabase, database } from '../support/engine';
import { EventPump } from '../support/pump';

/** Admin dashboard, the Case Workflow report and the activity log. */
describe('insights: dashboard, module report, activity', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  let pump: EventPump;
  let insights: InsightsService;
  const ids: Record<string, string> = {};
  const renderer = new RendererService(new FieldTypeRegistry());
  const approvals = new ApprovalService();
  const catalog = new CatalogService(renderer, approvals);
  const types = new TaskTypeRegistry();
  types.register(new WorkflowCaseHandler());
  const tasks = new BaseTaskService(types, catalog, renderer, approvals);
  const admin = { roles: ['platform.catalog_admin'] };
  const m = () => pool('app_migrator');
  const asStudioAdmin = <T>(fn: () => Promise<T>) => asUser(t, u.boss!, fn, { roles: ['studio.admin'] });

  const decide = async (taskId: string, decision: 'approve' | 'reject' | 'return') => {
    const a = await asUser(t, u.hr!, () => approvals.forTask(taskId));
    const step = a!.steps.find((s) => s.state === 'open')!;
    await asUser(t, u.hr!, () => approvals.decide({ taskId, stepId: step.id, decision, comment: decision === 'approve' ? undefined : 'see note' }));
    await pump.drain(t.tenantId);
  };

  beforeAll(async () => {
    t = await createTenant('insights');
    u = await addUsers(t, ['admin2', 'hr', 'boss']);
    await m().query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, valid, reason) VALUES ($1, 'admin', $2, tstzrange(now(), now() + interval '30 days'), 'test')`,
      [t.tenantId, u.boss],
    );
    pump = new EventPump();
    new WorkflowCaseLifecycle(pump.registry, approvals, catalog, new DelegationService()).onModuleInit();
    const reports = new ReportRegistry();
    reports.register(caseWorkflowReport);
    insights = new InsightsService(database(), reports, { configured: () => false } as unknown as DirectorySyncService);

    const a = await asUser(t, t.bob, () => approvals.createDefinitionVersion('ins-flow', 'Flow', { stages: [{ key: 'hr', name: 'HR', approvers: [{ type: 'user', userId: u.hr }] }] }), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(a.versionId), admin);
    const f = await asUser(t, t.bob, () => catalog.createFormVersion({ code: 'ins-form', name: 'Form', schema: { fields: [{ key: 'item', type: 'text', label: { en: 'Item' } }] } }), admin);
    await asUser(t, u.admin2!, () => catalog.publishFormVersion(f.versionId), admin);
    const s = await asUser(
      t,
      t.bob,
      () => catalog.createServiceVersion({ code: 'stationery', sysClassName: 'workflow_case', name: 'Stationery', nameAr: 'قرطاسية', category: 'Admin', formVersionId: f.versionId, approvalDefinitionVersionId: a.versionId }),
      admin,
    );
    await asUser(t, u.admin2!, () => catalog.publishServiceVersion(s.versionId), admin);
    await asUser(t, t.bob, () => catalog.setAudience('stationery', [{ kind: 'everyone' }]), admin);

    for (const k of ['approved', 'rejected', 'returned', 'late']) {
      const r = await asUser(t, t.alice, () => tasks.createRequest('stationery', { formData: { item: k }, companyId: t.companyA }));
      ids[k] = r.id;
    }
    await pump.drain(t.tenantId);
    await decide(ids.approved!, 'approve');
    await decide(ids.rejected!, 'reject');
    await decide(ids.returned!, 'return');
    // A request-level timer that ran out yesterday.
    const cal = await m().query(
      `INSERT INTO app.business_calendar (tenant_id, code, name, timezone, working_hours) VALUES ($1, 'c', 'C', 'UTC', '{}') RETURNING id`,
      [t.tenantId],
    );
    await m().query(
      `INSERT INTO app.task_sla (tenant_id, task_id, scope, calendar_id, target_minutes, warning_percent, started_at, due_at, warning_at)
       VALUES ($1, $2, 'task', $3, 60, 80, now() - interval '2 days', now() - interval '1 day', now() - interval '1 day 1 hour')`,
      [t.tenantId, ids.late, cal.rows[0].id],
    );
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('refuses people who are not tenant-wide Studio admins or auditors', async () => {
    await expect(asUser(t, t.alice, () => insights.dashboard())).rejects.toMatchObject({ response: { code: 'insights_reader_required' } });
    await expect(asUser(t, t.alice, () => insights.activity(u.hr!))).rejects.toMatchObject({ response: { code: 'insights_reader_required' } });
  });

  it('shows open and overdue requests, delivery health and directory status', async () => {
    const d = await asStudioAdmin(() => insights.dashboard());
    expect(d.requests).toMatchObject({ open: 2, opened7d: 4, closed7d: 2 });
    expect(d.overdue.count).toBe(1);
    expect(d.overdue.items[0]).toMatchObject({ taskId: ids.late, scope: 'task' });
    expect(d.directory).toMatchObject({ connected: false, last: null });
    expect(d.notifications.failures).toEqual([]);
    expect(d.reports).toEqual(['cw']);
  });

  it('reports Case Workflow requests by service', async () => {
    const r = await asStudioAdmin(() => insights.report('cw', 30));
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      key: 'stationery',
      label: { en: 'Stationery', ar: 'قرطاسية' },
      values: { submitted: 4, open: 2, approved: 1, rejected: 1, returned: 1, overdue: 1, onTime: 100 },
    });
    expect(r.totals).toMatchObject({ submitted: 4, overdue: 1 });
    await expect(asStudioAdmin(() => insights.report('nope', 30))).rejects.toMatchObject({ status: 404 });
    const list = await asStudioAdmin(() => insights.requests('cw', 30));
    expect(list.fields).toEqual([expect.objectContaining({ key: 'item', label: { en: 'Item' }, services: ['stationery'] })]);
    expect(list.rows).toHaveLength(4);
    expect(list.rows.every((x) => typeof x.values.item === 'string')).toBe(true);
  });

  it('gives the reports page its figures and chart series', async () => {
    const o = await asStudioAdmin(() => insights.overview('cw', 30));
    expect(o).toMatchObject({ submitted: 4, submittedBefore: 0, overdue: 1 });
    expect(o.weeks).toHaveLength(12);
    expect(o.weeks.at(-1)!.count).toBe(4);
    expect(o.outcomes).toMatchObject({ approved: 1, rejected: 1 });
    expect(o.services).toEqual([expect.objectContaining({ key: 'stationery', decided: 2 })]);
    expect(o.mostReturned).toMatchObject({ label: { en: 'Stationery' }, count: 1 });
    expect(o.waiting.every((w) => w.waiting > 0)).toBe(true);
    await expect(asStudioAdmin(() => insights.overview('nope', 30))).rejects.toMatchObject({ status: 404 });
  });

  it('lists what a person did, newest first, without the changed values', async () => {
    const hr = await asStudioAdmin(() => insights.activity(u.hr!));
    const decisions = hr.items.filter((i) => i.kind === 'decision');
    expect(decisions.map((d) => d.action).sort()).toEqual(['approve', 'reject', 'return']);
    const alice = await asStudioAdmin(() => insights.activity(t.alice));
    const created = alice.items.filter((i) => i.table === 'task' && i.action === 'insert');
    expect(created).toHaveLength(4);
    expect(Object.keys(created[0]!.summary).every((k) => ['number', 'state'].includes(k))).toBe(true);
    const times = alice.items.map((i) => i.at);
    expect([...times].sort().reverse()).toEqual(times);
  });
});
