import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { defaultTemplateSets, NotificationAdminService } from '../../src/platform/notification/notification-admin.service';
import { NotificationConsumer } from '../../src/platform/notification/notification.consumer';
import { NotificationService } from '../../src/platform/notification/notification.service';
import { loadConfig } from '../../src/platform/shared/config/config';
import { setTestEnv } from '../support/app';
import { closePools, createTenant, inTx, insertTask, pool, type TenantFixture, userCtx } from '../support/db';
import { addUsers, asUser, closeDatabase } from '../support/engine';
import { EventPump } from '../support/pump';

/** Phase 5: notification templates edited in the Studio (both languages, conditions), and the default Case Workflow set. */
describe('notification templates in the Studio', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  let pump: EventPump;
  setTestEnv();
  const config = { ...loadConfig(), SMTP_URL: 'json:' };
  const notifications = new NotificationService(config);
  const admin = new NotificationAdminService();
  const approvals = new ApprovalService();
  const asStudioAdmin = <T>(fn: () => Promise<T>) => asUser(t, t.bob, fn, { roles: ['studio.admin'] });
  const base = {
    code: 'done',
    name: 'Request decided',
    eventType: 'approval.completed.v1',
    channel: 'email',
    recipients: ['requester'],
    bodies: [
      { locale: 'en', subject: 'Decided: {{task.number}}', body: '<p>{{event.outcome}}</p>' },
      { locale: 'ar', subject: 'تم البت: {{task.number}}', body: '<p>{{event.outcome}}</p>' },
    ],
  };

  beforeAll(async () => {
    t = await createTenant('ntfs');
    u = await addUsers(t, ['manager', 'admin2']);
    const m = pool('app_migrator');
    await m.query(`UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.alice, u.manager]);
    await m.query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, valid, reason) VALUES ($1, 'admin', $2, tstzrange(now(), now() + interval '30 days'), 'test')`,
      [t.tenantId, t.bob],
    );
    pump = new EventPump();
    new NotificationConsumer(pump.registry, notifications).onModuleInit();
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('checks templates: variables the event has, condition fields, subjects, an English text', async () => {
    const bad = async (over: Record<string, unknown>, code: string) =>
      expect(asStudioAdmin(() => admin.create({ ...base, ...over }))).rejects.toMatchObject({ response: { code } });
    await bad({ bodies: [{ locale: 'en', subject: 'x', body: '{{event.stage_name}}' }] }, 'template_variable_unknown');
    await bad({ condition: 'amount > 5' }, 'template_condition_field');
    await bad({ condition: "outcome ==" }, 'template_condition_invalid');
    await bad({ bodies: [{ locale: 'en', body: 'no subject' }] }, 'template_subject_required');
    await bad({ bodies: [{ locale: 'ar', subject: 'x', body: 'x' }] }, 'template_english_required');
    await expect(asUser(t, t.alice, () => admin.list())).rejects.toMatchObject({ response: { code: 'notification_admin_required' } });
  });

  it('sends only when the condition holds, in the recipient language', async () => {
    await asStudioAdmin(() => admin.create({ ...base, code: 'rejected', name: 'Rejected', condition: "outcome == 'rejected'" }));
    const approved = await asStudioAdmin(() => admin.create({ ...base, code: 'approved', name: 'Approved', nameAr: 'معتمد', condition: "outcome == 'approved'" }));
    const def = await asUser(t, t.bob, () => approvals.createDefinitionVersion('decide-flow', 'N', { stages: [{ key: 'm', name: 'M', approvers: [{ type: 'manager_of_requester' }] }] }), {
      roles: ['platform.catalog_admin'],
    });
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(def.versionId), { roles: ['platform.catalog_admin'] });
    const taskId = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice })).then((r) => r.id);
    const { stepId } = await asUser(t, t.alice, () => approvals.start({ taskId, definitionVersionId: def.versionId, requesterId: t.alice, context: {} }));
    await asUser(t, u.manager!, () => approvals.decide({ taskId, stepId, decision: 'reject', comment: 'Not this year' }));
    await pump.drain(t.tenantId);
    const msgs = await pool('app_migrator').query(
      `SELECT t.code, m.subject, m.body FROM app.notification_message m JOIN app.notification_template t ON t.tenant_id = m.tenant_id AND t.id = m.template_id WHERE m.task_id = $1`,
      [taskId],
    );
    expect(msgs.rows).toEqual([{ code: 'rejected', subject: expect.stringMatching(/^Decided: /), body: '<p>rejected</p>' }]);
    // Switch one off, edit another: the list shows it.
    await asStudioAdmin(() => admin.setActive(approved.id, false));
    const list = await asStudioAdmin(() => admin.list());
    expect(list.find((x) => x.code === 'approved')).toMatchObject({ active: false, nameAr: 'معتمد' });
    const log = await asStudioAdmin(() => admin.log({}));
    expect(log[0]).toMatchObject({ templateName: 'Rejected', status: 'queued' });
  });

  it('accepts the default Case Workflow set and previews it with sample values', async () => {
    const defaults = JSON.parse(readFileSync('definitions/case-workflow/notifications.json', 'utf8')) as { templates: Record<string, unknown>[] };
    const before = (await asStudioAdmin(() => admin.list())).length;
    for (const tpl of defaults.templates) await asStudioAdmin(() => admin.create({ ...tpl, sysClassName: null }));
    expect((await asStudioAdmin(() => admin.list())).length).toBe(before + defaults.templates.length);
    const p = admin.preview({ channel: 'email', bodies: (defaults.templates[4] as { bodies: unknown[] }).bodies });
    expect(p[1]!.subject).toBe('تم رفض طلبك CW-2026-000123');
  });

  it("adds each module's missing default templates once, and every module with work items ships some", async () => {
    const sets = defaultTemplateSets();
    const classes = new Set(sets.flatMap((x) => x.templates.map((tpl) => tpl.sysClassName)));
    // Each module's own items: Case requests, memos and the copies sent to people.
    for (const c of ['workflow_case', 'cts_correspondence', 'cts_delivery']) expect(classes, c).toContain(c);
    const known = await pool('app_migrator').query<{ sys_class_name: string }>(`SELECT sys_class_name FROM app.class_registry`);
    for (const c of classes) if (c) expect(known.rows.map((r) => r.sys_class_name)).toContain(c);

    const first = await asStudioAdmin(() => admin.installDefaults());
    expect(first.added).toEqual(expect.arrayContaining(['cts.approval-needed', 'cts.received', 'cts.action-late']));
    // The Case Workflow set was added above under the same codes: left as it is.
    expect(first.added).not.toContain('cw.received');
    expect((await asStudioAdmin(() => admin.installDefaults())).added).toEqual([]);
    const late = admin.preview({ channel: 'email', bodies: sets.find((x) => x.module === 'cts')!.templates.find((x) => x.code === 'cts.action-late')!.bodies });
    expect(late[1]!.subject).toBe('تذكير: المذكرة CW-2026-000123 بانتظار إجرائك');
  });
});
