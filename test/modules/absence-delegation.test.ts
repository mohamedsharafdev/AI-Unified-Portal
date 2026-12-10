import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { caseSettingsValidator } from '../../src/modules/case-workflow/case-workflow.settings';
import { WorkflowCaseHandler } from '../../src/modules/case-workflow/workflow-case.handler';
import { WorkflowCaseLifecycle } from '../../src/modules/case-workflow/workflow-case.lifecycle';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { CatalogService } from '../../src/platform/catalog/catalog.service';
import { TypeSettingsRegistry } from '../../src/platform/catalog/type-settings';
import { DelegationService } from '../../src/platform/delegation/public-api';
import { FieldTypeRegistry } from '../../src/platform/renderer/field-types';
import { RendererService } from '../../src/platform/renderer/renderer.service';
import { BaseTaskService } from '../../src/platform/task/base-task.service';
import { TaskTypeRegistry } from '../../src/platform/task/task-type-registry';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { addUsers, asUser, closeDatabase } from '../support/engine';
import { EventPump } from '../support/pump';

/** Automatic delegation during leave: an approved absence request delegates the requester's approvals for its dates. */
describe('Case Workflow: delegation during leave', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  let pump: EventPump;
  const renderer = new RendererService(new FieldTypeRegistry());
  const approvals = new ApprovalService();
  const settings = new TypeSettingsRegistry();
  settings.register(caseSettingsValidator);
  const catalog = new CatalogService(renderer, approvals, settings);
  const types = new TaskTypeRegistry();
  types.register(new WorkflowCaseHandler());
  const tasks = new BaseTaskService(types, catalog, renderer, approvals);
  const admin = { roles: ['platform.catalog_admin'] };
  const m = () => pool('app_migrator');
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

  const delegationsFor = async (taskId: string) =>
    (
      await m().query(
        `SELECT delegator_id, delegate_id, lower(valid) AS valid_from, upper(valid) AS valid_to FROM app.delegation WHERE tenant_id = $1 AND source_task_id = $2`,
        [t.tenantId, taskId],
      )
    ).rows;

  const requestAndApprove = async (requester: string, formData: Record<string, unknown>) => {
    const r = await asUser(t, requester, () => tasks.createRequest('annual-leave', { formData, companyId: t.companyA }));
    await pump.drain(t.tenantId);
    const a = await asUser(t, u.hr!, () => approvals.forTask(r.id));
    await asUser(t, u.hr!, () => approvals.decide({ taskId: r.id, stepId: a!.steps[0]!.id, decision: 'approve' }));
    await pump.drain(t.tenantId);
    return r.id;
  };

  beforeAll(async () => {
    t = await createTenant('absence');
    u = await addUsers(t, ['admin2', 'hr', 'boss', 'stand_in']);
    await m().query(`UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.alice, u.boss]);
    pump = new EventPump();
    new WorkflowCaseLifecycle(pump.registry, approvals, catalog, new DelegationService()).onModuleInit();
    const a = await asUser(t, t.bob, () => approvals.createDefinitionVersion('leave-ok', 'Leave', { stages: [{ key: 'hr', name: 'HR', approvers: [{ type: 'user', userId: u.hr }] }] }), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(a.versionId), admin);
    const fields = [
      { key: 'first_day', type: 'date', label: { en: 'First day' }, required: true },
      { key: 'last_day', type: 'date', label: { en: 'Last day' }, required: true },
      { key: 'cover', type: 'user', label: { en: 'Who covers' } },
    ];
    const f = await asUser(t, t.bob, () => catalog.createFormVersion({ code: 'leave-dates', name: 'Leave', schema: { fields } }), admin);
    await asUser(t, u.admin2!, () => catalog.publishFormVersion(f.versionId), admin);
    const s = await asUser(
      t,
      t.bob,
      () =>
        catalog.createServiceVersion({
          code: 'annual-leave',
          sysClassName: 'workflow_case',
          name: 'Annual leave',
          category: 'HR',
          formVersionId: f.versionId,
          approvalDefinitionVersionId: a.versionId,
          typeSettings: { absence: { fromField: 'first_day', toField: 'last_day', delegateField: 'cover' } },
        }),
      admin,
    );
    await asUser(t, u.admin2!, () => catalog.publishServiceVersion(s.versionId), admin);
    await asUser(t, t.bob, () => catalog.setAudience('annual-leave', [{ kind: 'everyone' }]), admin);
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('rejects absence settings that name the same field twice', () => {
    expect(caseSettingsValidator.validate({ absence: { fromField: 'a', toField: 'a' } }).issues).toHaveLength(1);
    expect(caseSettingsValidator.validate({ absence: { fromField: 'a', toField: 'b' } })).toEqual({ settings: { absence: { fromField: 'a', toField: 'b' } }, issues: [] });
  });

  it('checks the absence fields against the form', () => {
    const fields = [
      { key: 'first_day', type: 'date' },
      { key: 'last_day', type: 'text' },
    ];
    const issues = caseSettingsValidator.checkAgainstForm!({ absence: { fromField: 'first_day', toField: 'last_day', delegateField: 'cover' } }, fields);
    expect(issues.map((i) => i.path)).toEqual(['absence.toField', 'absence.delegateField']);
  });

  it('delegates to the person chosen on the form, for the leave days, once', async () => {
    const id = await requestAndApprove(t.alice, { first_day: day(3), last_day: day(5), cover: u.stand_in });
    const rows = await delegationsFor(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ delegator_id: t.alice, delegate_id: u.stand_in });
    const span = (rows[0].valid_to.getTime() - rows[0].valid_from.getTime()) / 86_400_000;
    expect(span).toBe(3);
    expect(await pump.drain(t.tenantId)).toBe(0);
    expect(await delegationsFor(id)).toHaveLength(1);
  });

  it('falls back to the manager, and keeps an existing delegation that overlaps', async () => {
    const overlapping = await requestAndApprove(t.alice, { first_day: day(4), last_day: day(8) });
    expect(await delegationsFor(overlapping)).toHaveLength(0);
    const later = await requestAndApprove(t.alice, { first_day: day(20), last_day: day(21) });
    expect((await delegationsFor(later))[0]).toMatchObject({ delegator_id: t.alice, delegate_id: u.boss });
  });

  it('creates nothing for leave already over, or when there is nobody to delegate to', async () => {
    const past = await requestAndApprove(t.alice, { first_day: day(-10), last_day: day(-8) });
    expect(await delegationsFor(past)).toHaveLength(0);
    const noManager = await requestAndApprove(t.bob, { first_day: day(40), last_day: day(41) });
    expect(await delegationsFor(noManager)).toHaveLength(0);
    const r = await m().query(`SELECT state FROM app.task WHERE tenant_id = $1 AND id = $2`, [t.tenantId, noManager]);
    expect(r.rows[0].state).toBe('closed');
  });
});
