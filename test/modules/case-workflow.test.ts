import { DelegationService } from '../../src/platform/delegation/public-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkflowCaseHandler } from '../../src/modules/case-workflow/workflow-case.handler';
import { WorkflowCaseLifecycle } from '../../src/modules/case-workflow/workflow-case.lifecycle';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { CatalogService } from '../../src/platform/catalog/catalog.service';
import { FieldTypeRegistry } from '../../src/platform/renderer/field-types';
import { RendererService } from '../../src/platform/renderer/renderer.service';
import { BaseTaskService } from '../../src/platform/task/base-task.service';
import { TaskTypeRegistry } from '../../src/platform/task/task-type-registry';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { addUsers, asUser, closeDatabase } from '../support/engine';
import { EventPump } from '../support/pump';

/** workflow_case, first slice: stores the request and closes it when its approval ends. */
describe('Case Workflow: workflow_case', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  let pump: EventPump;
  let svcVersion: string;
  let flowVersion: string;
  const renderer = new RendererService(new FieldTypeRegistry());
  const approvals = new ApprovalService();
  const catalog = new CatalogService(renderer, approvals);
  const types = new TaskTypeRegistry();
  types.register(new WorkflowCaseHandler());
  const tasks = new BaseTaskService(types, catalog, renderer, approvals);
  const admin = { roles: ['platform.catalog_admin'] };
  const m = () => pool('app_migrator');

  const caseRow = async (id: string) =>
    (await m().query(`SELECT * FROM app.workflow_case WHERE tenant_id = $1 AND id = $2`, [t.tenantId, id])).rows[0];
  const taskRow = async (id: string) =>
    (await m().query(`SELECT number, state, closed_at FROM app.task WHERE tenant_id = $1 AND id = $2`, [t.tenantId, id])).rows[0];
  const submit = (item: string) =>
    asUser(t, t.alice, () => tasks.createRequest('leave', { formData: { item }, companyId: t.companyA }));

  beforeAll(async () => {
    t = await createTenant('cw');
    u = await addUsers(t, ['admin2', 'manager', 'director']);
    pump = new EventPump();
    new WorkflowCaseLifecycle(pump.registry, approvals, catalog, new DelegationService()).onModuleInit();
    const spec = {
      stages: [
        { key: 'manager', name: 'Manager', approvers: [{ type: 'user', userId: u.manager }] },
        { key: 'director', name: 'Director', approvers: [{ type: 'user', userId: u.director }] },
      ],
    };
    const a = await asUser(t, t.bob, () => approvals.createDefinitionVersion('leave-flow', 'Leave', spec), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(a.versionId), admin);
    flowVersion = a.versionId;
    const f = await asUser(t, t.bob, () => catalog.createFormVersion({ code: 'leave-form', name: 'Leave', schema: { fields: [{ key: 'item', type: 'text', label: { en: 'Item' }, required: true }] } }), admin);
    await asUser(t, u.admin2!, () => catalog.publishFormVersion(f.versionId), admin);
    const s = await asUser(
      t,
      t.bob,
      () => catalog.createServiceVersion({ code: 'leave', sysClassName: 'workflow_case', name: 'Leave request', category: 'HR', formVersionId: f.versionId, approvalDefinitionVersionId: a.versionId }),
      admin,
    );
    await asUser(t, u.admin2!, () => catalog.publishServiceVersion(s.versionId), admin);
    await asUser(t, t.bob, () => catalog.setAudience('leave', [{ kind: 'everyone' }]), admin);
    svcVersion = s.versionId;
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('stores the request with versions copied from the service version, numbered REQ', async () => {
    const r = await submit('laptop');
    expect(r.number).toMatch(/^REQ\d+$/);
    expect(r.request).toMatchObject({ serviceVersionId: svcVersion, formData: { item: 'laptop' } });
    const row = await caseRow(r.id);
    expect(row).toMatchObject({ service_version_id: svcVersion, workflow_version_id: flowVersion, case_state: "awaiting_approval", outcome: null });
    expect(row.service_id).toEqual(expect.any(String));
  });

  it('tracks the open stage, freezes the snapshot, and closes the request when approved', async () => {
    const r = await submit('approve me');
    await pump.drain(t.tenantId);
    let row = await caseRow(r.id);
    expect(row.current_stage).toBe('manager');
    expect(row.approval_snapshot.stages.map((s: { key: string }) => s.key)).toEqual(['manager', 'director']);

    const a1 = await asUser(t, u.manager!, () => approvals.forTask(r.id));
    await asUser(t, u.manager!, () => approvals.decide({ taskId: r.id, stepId: a1!.steps[0]!.id, decision: 'approve' }));
    await pump.drain(t.tenantId);
    expect((await caseRow(r.id)).current_stage).toBe('director');
    expect((await taskRow(r.id)).state).toBe('open');

    const a2 = await asUser(t, u.director!, () => approvals.forTask(r.id));
    const open = a2!.steps.find((s) => s.state === 'open')!;
    await asUser(t, u.director!, () => approvals.decide({ taskId: r.id, stepId: open.id, decision: 'approve' }));
    await pump.drain(t.tenantId);
    row = await caseRow(r.id);
    expect(row).toMatchObject({ outcome: 'approved', current_stage: null });
    expect(await taskRow(r.id)).toMatchObject({ state: 'closed', closed_at: expect.any(Date) });

    const detail = await asUser(t, t.alice, () => tasks.get(r.id));
    expect(detail.extension).toMatchObject({ outcome: 'approved', currentStage: null });
  });

  it('closes a rejected request with outcome rejected', async () => {
    const r = await submit('reject me');
    await pump.drain(t.tenantId);
    const a = await asUser(t, u.manager!, () => approvals.forTask(r.id));
    await asUser(t, u.manager!, () => approvals.decide({ taskId: r.id, stepId: a!.steps[0]!.id, decision: 'reject', comment: 'Not this year' }));
    await pump.drain(t.tenantId);
    expect(await caseRow(r.id)).toMatchObject({ outcome: 'rejected', current_stage: null });
    expect((await taskRow(r.id)).state).toBe('closed');
  });

  it('keeps a cancelled request cancelled, recording the outcome', async () => {
    const r = await submit('cancel me');
    await pump.drain(t.tenantId);
    await asUser(t, t.alice, () => tasks.cancel(r.id));
    await pump.drain(t.tenantId);
    expect(await caseRow(r.id)).toMatchObject({ outcome: 'cancelled' });
    expect((await taskRow(r.id)).state).toBe('cancelled');
  });

  it('refuses changes to frozen columns, even from the owner role', async () => {
    const r = await submit('frozen');
    await pump.drain(t.tenantId);
    await expect(m().query(`UPDATE app.workflow_case SET approval_snapshot = '{}' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id])).rejects.toMatchObject({
      constraint: 'workflow_case_snapshot_frozen',
    });
    await expect(m().query(`UPDATE app.workflow_case SET workflow_version_id = NULL WHERE tenant_id = $1 AND id = $2`, [t.tenantId, r.id])).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('applies each event once (redelivery is a no-op)', async () => {
    const r = await submit('once');
    await pump.drain(t.tenantId);
    expect(await pump.drain(t.tenantId)).toBe(0);
    expect((await caseRow(r.id)).current_stage).toBe('manager');
  });

  it('lets drafts be edited without changing their versions', async () => {
    const d = await asUser(t, t.alice, () => tasks.createRequest('leave', { formData: {}, submit: false, companyId: t.companyA }));
    expect((await caseRow(d.id)).service_version_id).toBe(svcVersion);
    await asUser(t, t.alice, () => tasks.updateDraft(d.id, { item: 'later' }));
    expect((await caseRow(d.id)).form_data).toEqual({ item: 'later' });
    const s = await asUser(t, t.alice, () => tasks.submitDraft(d.id));
    expect(s.number).toMatch(/^REQ/);
  });
});
