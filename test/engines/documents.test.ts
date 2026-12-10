import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkflowCaseHandler } from '../../src/modules/case-workflow/workflow-case.handler';
import { WorkflowCaseLifecycle } from '../../src/modules/case-workflow/workflow-case.lifecycle';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { CatalogService } from '../../src/platform/catalog/catalog.service';
import { DelegationService } from '../../src/platform/delegation/public-api';
import { DocumentsConsumer } from '../../src/platform/documents/documents.consumer';
import { DocumentsService } from '../../src/platform/documents/documents.service';
import { bodyText, minimalDocx } from '../../src/platform/documents/docx';
import { FieldTypeRegistry } from '../../src/platform/renderer/field-types';
import { RendererService } from '../../src/platform/renderer/renderer.service';
import { BaseTaskService } from '../../src/platform/task/base-task.service';
import { TaskTypeRegistry } from '../../src/platform/task/task-type-registry';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { addUsers, asUser, closeDatabase } from '../support/engine';
import { EventPump } from '../support/pump';

// 2x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAC0lEQVR42mNgAAIAAAUAAeImBZsAAAAASUVORK5CYII=', 'base64');

/** Documents: signatures, stamps, Word templates mapped in the Studio, and the document made on approval. */
describe('Documents engine', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  let pump: EventPump;
  let templateId: string;
  let salesId: string;
  const renderer = new RendererService(new FieldTypeRegistry());
  const approvals = new ApprovalService();
  const catalog = new CatalogService(renderer, approvals);
  const types = new TaskTypeRegistry();
  types.register(new WorkflowCaseHandler());
  const tasks = new BaseTaskService(types, catalog, renderer, approvals);
  const docs = new DocumentsService(catalog, approvals, types);
  const admin = { roles: ['platform.catalog_admin'] };
  const studio = (role: string) => ({ roles: [`studio.${role}`] });
  const m = () => pool('app_migrator');

  beforeAll(async () => {
    t = await createTenant('docs');
    u = await addUsers(t, ['admin2', 'manager', 'director', 'designer', 'publisher', 'peopleadmin']);
    pump = new EventPump();
    new WorkflowCaseLifecycle(pump.registry, approvals, catalog, new DelegationService()).onModuleInit();
    new DocumentsConsumer(pump.registry, docs).onModuleInit();
    const spec = {
      stages: [
        { key: 'manager', name: 'Manager', nameAr: 'المدير', approvers: [{ type: 'user', userId: u.manager }] },
        { key: 'director', name: 'Director', nameAr: 'المدير العام', approvers: [{ type: 'user', userId: u.director }] },
      ],
    };
    const a = await asUser(t, t.bob, () => approvals.createDefinitionVersion('leave-flow', 'Leave', spec), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(a.versionId), admin);
    const fields = [
      { key: 'employee_name', type: 'text', label: { en: 'Employee name', ar: 'اسم الموظف' }, required: true },
      { key: 'start', type: 'date', label: { en: 'First day' } },
      { key: 'kind', type: 'select', label: { en: 'Kind' }, options: [{ value: 'annual', label: { en: 'Annual', ar: 'سنوية' } }] },
    ];
    const f = await asUser(t, t.bob, () => catalog.createFormVersion({ code: 'leave-form', name: 'Leave', schema: { fields } }), admin);
    await asUser(t, u.admin2!, () => catalog.publishFormVersion(f.versionId), admin);
    const s = await asUser(
      t,
      t.bob,
      () => catalog.createServiceVersion({ code: 'leave', sysClassName: 'workflow_case', name: 'Leave request', nameAr: 'طلب إجازة', category: 'HR', formVersionId: f.versionId, approvalDefinitionVersionId: a.versionId }),
      admin,
    );
    await asUser(t, u.admin2!, () => catalog.publishServiceVersion(s.versionId), admin);
    await asUser(t, t.bob, () => catalog.setAudience('leave', [{ kind: 'everyone' }]), admin);
    await m().query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, app_code, valid)
       VALUES ($1, 'designer', $2, 'cw', tstzrange(now(), now() + interval '30 days')),
              ($1, 'publisher', $3, 'cw', tstzrange(now(), now() + interval '30 days')),
              ($1, 'admin', $4, NULL, tstzrange(now(), now() + interval '30 days'))`,
      [t.tenantId, u.designer, u.publisher, u.peopleadmin],
    );
    salesId = (await m().query(`INSERT INTO app.org_unit (tenant_id, name, name_ar) VALUES ($1, 'Sales', 'المبيعات') RETURNING id`, [t.tenantId])).rows[0].id;
    await m().query(`UPDATE app.app_user SET org_unit_id = $3, display_name = 'Omar Haddad' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, u.manager, salesId]);
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('keeps a signature per language that only its owner (and people admins) can see', async () => {
    const list = await asUser(t, u.manager!, () => docs.setMySignature('ar', 'drawn', PNG));
    expect(list).toEqual([{ locale: 'ar', source: 'drawn', updatedAt: expect.any(String) }]);
    await asUser(t, u.manager!, () => docs.setMySignature('ar', 'drawn', PNG));
    // Replacing it removed the old image.
    expect((await m().query(`SELECT count(*)::int AS n FROM app.document_blob WHERE tenant_id = $1`, [t.tenantId])).rows[0].n).toBe(1);
    const others = await asUser(t, u.director!, () => docs.signaturesOf(u.manager!));
    expect(others).toEqual([]);
    expect(await asUser(t, u.peopleadmin!, () => docs.signaturesOf(u.manager!), studio('admin'))).toHaveLength(1);
    await expect(asUser(t, u.manager!, () => docs.setMySignature('ar', 'drawn', Buffer.from('GIF89a....')))).rejects.toMatchObject({ response: { code: 'image_type' } });
  });

  it('lets people admins, and only them, keep department stamps', async () => {
    await expect(asUser(t, u.manager!, () => docs.setStamp(salesId, 'generated', PNG))).rejects.toMatchObject({ response: { code: 'people_admin_only' } });
    const stamps = await asUser(t, u.peopleadmin!, () => docs.setStamp(salesId, 'generated', PNG), studio('admin'));
    expect(stamps).toEqual([{ orgUnitId: salesId, source: 'generated', updatedAt: expect.any(String) }]);
  });

  it('maps a Word template to the form in the Studio, published by someone other than its author', async () => {
    const tpl = await asUser(t, u.designer!, () => docs.createTemplate('cw', 'leave', { name: 'Leave letter', nameAr: 'خطاب إجازة', locale: 'ar' }), studio('designer'));
    templateId = tpl.id;
    const word = Buffer.from(minimalDocx(['الموظف: {{employee_name}}', 'من {{start}} ({{kind}})', 'رقم الطلب {{request.number}}', '{{note}}'], true));
    const up = await asUser(t, u.designer!, () => docs.uploadDraft(templateId, 'leave.docx', word), studio('designer'));
    expect(up.draft).toMatchObject({ locale: 'ar', placeholders: ['employee_name', 'start', 'kind', 'request.number', 'note'] });
    expect(up.draft!.mapping).toEqual({ employee_name: 'field:employee_name', start: 'field:start', kind: 'field:kind', 'request.number': 'request.number', note: '' });
    await expect(asUser(t, u.designer!, () => docs.updateDraft(templateId, { mapping: { note: 'field:nope' } }), studio('designer'))).rejects.toMatchObject({
      response: { code: 'template_unknown_field' },
    });
    await asUser(t, u.designer!, () => docs.updateDraft(templateId, { mapping: { note: 'text:مع التحية' } }), studio('designer'));
    // Studio members only; the requester cannot touch templates.
    await expect(asUser(t, t.alice, () => docs.template(templateId))).rejects.toMatchObject({ response: { code: 'not_found' } });
    // Sample before publishing.
    const sample = await asUser(t, u.designer!, async () => docs.sample((await docs.template(templateId)).draft!.id), studio('designer'));
    expect(bodyText(sample.data)).toContain('«اسم الموظف»');
    // Maker-checker.
    await expect(asUser(t, u.designer!, () => docs.publish(templateId), studio('designer'))).rejects.toMatchObject({ response: { code: 'studio_forbidden' } });
    const pub = await asUser(t, u.publisher!, () => docs.publish(templateId), studio('publisher'));
    expect(pub.published).toMatchObject({ versionNo: 1, status: 'published', publishedBy: u.publisher });
    expect(pub.draft).toBeNull();
    // Frozen once published.
    await expect(
      m().query(`UPDATE app.document_template_version SET mapping = '{}' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, pub.published!.id]),
    ).rejects.toThrow(/frozen/);
  });

  it('makes the signed document when the request is approved; whoever sees the request downloads it, audited', async () => {
    const r = await asUser(t, t.alice, () =>
      tasks.createRequest('leave', { formData: { employee_name: 'Layla & Co', start: '2026-12-20', kind: 'annual' }, companyId: t.companyA }),
    );
    await pump.drain(t.tenantId);
    for (const who of [u.manager!, u.director!]) {
      const a = await asUser(t, who, () => approvals.forTask(r.id));
      const open = a!.steps.find((s) => s.state === 'open')!;
      await asUser(t, who, () => approvals.decide({ taskId: r.id, stepId: open.id, decision: 'approve' }));
      await pump.drain(t.tenantId);
    }
    await pump.drain(t.tenantId);
    const list = await asUser(t, t.alice, () => docs.forTask(r.id));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: 'ready', locale: 'ar', fileName: `خطاب إجازة ${r.number}.docx` });
    expect(list[0]!.signers.map((s) => [s.name, s.department, s.stage, s.signature, s.stamp])).toEqual([
      ['Omar Haddad', 'المبيعات', 'المدير', true, true],
      ['director', '', 'المدير العام', false, false],
    ]);
    const file = await asUser(t, t.alice, () => docs.download(list[0]!.id));
    const text = bodyText(file.data);
    expect(text).toContain('الموظف: Layla & Co');
    expect(text).toContain('(سنوية)');
    expect(text).toContain(`رقم الطلب ${r.number}`);
    expect(text).toContain('مع التحية');
    expect(text).toContain('الاعتمادات والتوقيعات');
    expect(text).toContain('Omar Haddad');
    const files = unzipSync(file.data);
    expect(Object.keys(files).filter((k) => k.startsWith('word/media/'))).toHaveLength(2);
    expect(strFromU8(files['word/document.xml']!)).toContain('<w:bidiVisual/>');
    const audit = await m().query(`SELECT count(*)::int AS n FROM app.sys_audit WHERE tenant_id = $1 AND action = 'read' AND table_name = 'app.generated_document'`, [t.tenantId]);
    expect(audit.rows[0].n).toBe(1);
    // Someone who cannot see the request sees no documents.
    expect(await asUser(t, t.carol, () => docs.forTask(r.id))).toEqual([]);
    // Once only.
    expect(await pool('app_migrator').query(`SELECT 1 FROM app.generated_document WHERE tenant_id = $1 AND task_id = $2`, [t.tenantId, r.id]).then((x) => x.rowCount)).toBe(1);
  });

  it('makes no document for a rejected request or an inactive template', async () => {
    const r = await asUser(t, t.alice, () => tasks.createRequest('leave', { formData: { employee_name: 'X' }, companyId: t.companyA }));
    await pump.drain(t.tenantId);
    const a = await asUser(t, u.manager!, () => approvals.forTask(r.id));
    await asUser(t, u.manager!, () => approvals.decide({ taskId: r.id, stepId: a!.steps[0]!.id, decision: 'reject', comment: 'no' }));
    await pump.drain(t.tenantId);
    expect(await asUser(t, t.alice, () => docs.forTask(r.id))).toEqual([]);
    await asUser(t, u.publisher!, () => docs.setActive(templateId, false), studio('publisher'));
    expect((await asUser(t, u.publisher!, () => docs.template(templateId), studio('publisher'))).active).toBe(false);
  });
});
