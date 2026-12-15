import { DelegationService } from '../../src/platform/delegation/public-api';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module';
import { WorkflowCaseLifecycle } from '../../src/modules/case-workflow/public-api';
import { ApprovalService } from '../../src/platform/approval/public-api';
import { CatalogService } from '../../src/platform/catalog/public-api';
import { createTestApp, provision, TestIdp } from '../support/app';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { addToGroup, addUsers, closeDatabase } from '../support/engine';
import { EventPump } from '../support/pump';

/**
 * Phase 3 gate (brief section 12): a new service is created with no code change,
 * entirely through the Studio API, under Studio governance: design-time roles
 * (scoped, time-limited), change requests, automatic validation, review with diff,
 * maker-checker publish, one-step rollback, audit, and Dev -> Test export/import.
 */
describe('Phase 3 gate: a new service with no code change', () => {
  let app: INestApplication;
  let idp: TestIdp;
  let idp2: TestIdp;
  const idpOf: Record<string, () => TestIdp> = {};
  let t: TenantFixture;
  let t2: TenantFixture;
  let u: Record<string, string>;
  let u2: Record<string, string>;
  let pump: EventPump;
  const oid: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;
  const auth = async (who: string) => `Bearer ${await (idpOf[who]?.() ?? idp).token(oid[who]!)}`;
  const post = async (who: string, path: string, body: unknown, status: number) => {
    const res = await http().post(api(path)).set('Authorization', await auth(who)).set('Idempotency-Key', randomUUID()).send(body as object);
    if (res.status !== status) throw new Error(`POST ${path} as ${who}: expected ${status}, got ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const put = async (who: string, path: string, body: unknown, status: number) =>
    (await http().put(api(path)).set('Authorization', await auth(who)).send(body as object).expect(status)).body;
  const get = async (who: string, path: string, status = 200) => (await http().get(api(path)).set('Authorization', await auth(who)).expect(status)).body;
  const year = () => new Date(Date.now() + 200 * 86_400_000).toISOString();

  const form = (extra: object[] = []) => ({
    fields: [
      { key: 'item', type: 'text', label: { en: 'Item', ar: 'الصنف' }, required: true, maxLength: 200 },
      { key: 'amount', type: 'number', label: { en: 'Amount', ar: 'المبلغ' }, required: true, min: 0 },
      ...extra,
    ],
  });
  let flowSpec: object;

  beforeAll(async () => {
    t = await createTenant('studio');
    u = await addUsers(t, ['admin', 'designer', 'publisher', 'auditor', 'manager', 'outsider']);
    t2 = await createTenant('studiotest');
    u2 = await addUsers(t2, ['admin2', 'designer2', 'publisher2']);
    idp = await TestIdp.create();
    await idp.register(t.tenantId);
    idp2 = await TestIdp.create();
    await idp2.register(t2.tenantId);
    for (const k of ['admin2', 'designer2', 'publisher2']) idpOf[k] = () => idp2;
    for (const k of ['admin', 'designer', 'publisher', 'auditor', 'manager', 'outsider']) oid[k] = await provision(t, u[k]!, [t.companyA]);
    oid.alice = await provision(t, t.alice, [t.companyA]);
    await addToGroup(t, t.groupOps, [u.manager!]);
    await pool('app_migrator').query(`UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.alice, u.manager]);
    // The first Studio admin is granted by operations at tenant set-up (no Studio user exists yet).
    await pool('app_migrator').query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, valid) VALUES ($1, 'admin', $2, tstzrange(now(), now() + interval '300 days'))`,
      [t.tenantId, u.admin],
    );
    flowSpec = {
      stages: [
        { key: 'manager', name: 'Line manager', approvers: [{ type: 'manager_of_requester' }], slaMinutes: 480 },
        { key: 'ops', name: 'Operations', condition: 'amount > 1000', approvers: [{ type: 'group', groupId: t.groupOps }] },
      ],
    };
    app = await createTestApp([idp, idp2], [AppModule]);
    pump = new EventPump();
    new WorkflowCaseLifecycle(pump.registry, app.get(ApprovalService), app.get(CatalogService), new DelegationService()).onModuleInit();
  });
  afterAll(async () => {
    await app?.close();
    await closeDatabase();
    await closePools();
  });

  it('design-time roles: only a Studio admin grants them, never to themselves, always time-limited and scoped', async () => {
    expect((await get('designer', '/studio/me')).grants).toEqual([]);
    await get('designer', '/studio/apps/cw/services', 403);
    await post('designer', '/studio/roles', { role: 'designer', userId: u.designer, validUntil: year() }, 403);
    await post('admin', '/studio/roles', { role: 'designer', userId: u.admin, validUntil: year() }, 403);
    await post('admin', '/studio/roles', { role: 'designer', userId: u.designer, appCode: 'cw', validUntil: new Date(Date.now() + 400 * 86_400_000).toISOString() }, 422);
    await post('admin', '/studio/roles', { role: 'designer', userId: u.designer, appCode: 'cw', validUntil: year(), reason: 'Case Workflow services' }, 201);
    await post('admin', '/studio/roles', { role: 'publisher', userId: u.publisher, appCode: 'cw', validUntil: year() }, 201);
    await post('admin', '/studio/roles', { role: 'auditor', userId: u.auditor, validUntil: year() }, 201);
    const me = await get('designer', '/studio/me');
    expect(me.grants).toEqual([{ role: 'designer', appCode: 'cw', serviceCode: null, validUntil: expect.any(String) }]);
    expect((await get('designer', '/studio/apps')).map((a: { code: string }) => a.code)).toEqual(['cw']);
    // Design-time roles are not run-time roles: they do not open the platform admin API.
    await post('designer', '/admin/catalog/forms', { code: 'sneaky', name: 'x', schema: form() }, 403);
    await get('designer', '/studio/roles', 403);
    // Three granted here, plus the first admin granted by operations.
    expect((await get('auditor', '/studio/roles')).length).toBe(4);
  });

  let changeId: string;
  let serviceVersionId: string;

  it('a designer builds a service in a change request; validation finds missing approvers and deleted fields in use', async () => {
    const c = await post('designer', '/studio/apps/cw/changes', { title: 'Purchase request' }, 201);
    changeId = c.id;
    expect(c.status).toBe('draft');
    let ch = await post('designer', `/studio/changes/${changeId}/forms`, { code: 'purchase-form', name: 'Purchase', schema: form() }, 201);
    const formItem = ch.items.find((i: { kind: string }) => i.kind === 'form');
    // A workflow whose condition reads a field that is not on the form, and an empty group.
    const emptyGroup = (await pool('app_migrator').query<{ id: string }>(`INSERT INTO app.app_group (tenant_id, name) VALUES ($1, 'Empty') RETURNING id`, [t.tenantId])).rows[0]!.id;
    ch = await post('designer', `/studio/changes/${changeId}/workflows`, {
      code: 'purchase-flow', name: 'Purchase approval',
      spec: { stages: [{ key: 'manager', name: 'Line manager', approvers: [{ type: 'manager_of_requester' }] }, { key: 'ops', name: 'Ops', condition: 'cost > 5', approvers: [{ type: 'group', groupId: emptyGroup }] }] },
    }, 201);
    const flowItem = ch.items.find((i: { kind: string }) => i.kind === 'approval');
    ch = await post('designer', `/studio/changes/${changeId}/services`, {
      code: 'purchase', sysClassName: 'workflow_case', name: 'Purchase request', nameAr: 'طلب شراء', category: 'Finance',
      formVersionId: formItem.versionId, approvalDefinitionVersionId: flowItem.versionId, payload: { audience: [{ kind: 'everyone' }] },
    }, 201);
    serviceVersionId = ch.items.find((i: { kind: string }) => i.kind === 'service').versionId;
    // A class of another app is refused.
    await post('designer', `/studio/changes/${changeId}/services`, { code: 'x-svc', sysClassName: 'test_dummy', name: 'x', category: 'x', formVersionId: formItem.versionId }, 422);
    // One draft per service: a second change cannot start another draft (it would point at this change's
    // unpublished form and flow); the service page sends the designer back to this change instead.
    const other = await post('designer', '/studio/apps/cw/changes', { title: 'Second try' }, 201);
    const refused = await post('designer', `/studio/changes/${other.id}/services`, {
      code: 'purchase', sysClassName: 'workflow_case', name: 'Purchase request', category: 'Finance', formVersionId: formItem.versionId,
    }, 409);
    expect(refused.code).toBe('service_draft_open');
    await post('designer', `/studio/changes/${changeId}/services`, {
      code: 'purchase', sysClassName: 'workflow_case', name: 'Purchase request', category: 'Finance', formVersionId: formItem.versionId,
    }, 409);
    await post('designer', `/studio/changes/${other.id}/withdraw`, {}, 200);
    const detail = await get('designer', '/studio/apps/cw/services/purchase');
    expect(detail.openChange).toEqual({ id: changeId, title: 'Purchase request', status: 'draft', versionId: serviceVersionId });

    const v = await post('designer', `/studio/changes/${changeId}/validate`, {}, 200);
    expect(v.ok).toBe(false);
    const messages = v.issues.filter((i: { severity: string }) => i.severity === 'error').map((i: { message: string }) => i.message);
    expect(messages).toEqual(expect.arrayContaining([expect.stringMatching(/'cost' is not on the form/), expect.stringMatching(/group has no members/)]));
    await post('designer', `/studio/changes/${changeId}/submit`, {}, 422);

    // Fix the workflow (the Approval Matrix Editor edits the draft in place).
    await put('designer', `/studio/changes/${changeId}/items/approval/${flowItem.versionId}`, { name: 'Purchase approval', spec: flowSpec }, 200);
    const ok = await post('designer', `/studio/changes/${changeId}/validate`, {}, 200);
    expect(ok).toMatchObject({ ok: true });
  });

  it('test run with fake data shows the stages, approvers and what happens, and creates nothing', async () => {
    const before = await pool('app_migrator').query(`SELECT count(*)::int AS n FROM app.task WHERE tenant_id = $1`, [t.tenantId]);
    const run = await post('designer', `/studio/changes/${changeId}/test-run`, { serviceVersionId, requesterId: t.alice, formData: { item: 'Chairs', amount: 5000 } }, 200);
    expect(run.formErrors).toEqual([]);
    expect(run.stages.map((s: { key: string; applies: boolean; approvers: string[] }) => [s.key, s.applies, s.approvers])).toEqual([
      ['manager', true, [u.manager]],
      ['ops', true, [u.manager]],
    ]);
    const small = await post('designer', `/studio/changes/${changeId}/test-run`, { serviceVersionId, requesterId: t.alice, formData: { item: 'Pen', amount: 5 } }, 200);
    expect(small.stages.map((s: { applies: boolean }) => s.applies)).toEqual([true, false]);
    const bad = await post('designer', `/studio/changes/${changeId}/test-run`, { serviceVersionId, formData: { item: 'Pen' } }, 200);
    expect(bad.formErrors.map((e: { field: string }) => e.field)).toEqual(['amount']);
    const after = await pool('app_migrator').query(`SELECT count(*)::int AS n FROM app.task WHERE tenant_id = $1`, [t.tenantId]);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('maker-checker: the designer cannot publish; a publisher reviews and publishes; then requests run on it', async () => {
    const sub = await post('designer', `/studio/changes/${changeId}/submit`, {}, 200);
    expect(sub.status).toBe('in_review');
    await put('designer', `/studio/changes/${changeId}/items/form/${sub.items[0].versionId}`, { name: 'x', schema: form() }, 409);
    await post('designer', `/studio/changes/${changeId}/publish`, {}, 403);
    // Not a Studio member: the change is not even visible.
    await post('outsider', `/studio/changes/${changeId}/publish`, {}, 404);
    expect(await get('alice', '/catalog/services')).toEqual([]);
    const pub = await post('publisher', `/studio/changes/${changeId}/publish`, { comment: 'Looks right' }, 200);
    expect(pub).toMatchObject({ status: 'published', reviewedBy: u.publisher });
    expect(pub.items.every((i: { status: string }) => i.status === 'published')).toBe(true);

    const list = await get('alice', '/catalog/services');
    expect(list.map((s: { code: string }) => s.code)).toEqual(['purchase']);
    const r = await post('alice', '/catalog/services/purchase/requests', { formData: { item: 'Desk', amount: 300 } }, 201);
    expect(r.number).toMatch(/^REQ\d+$/);
    await pump.drain(t.tenantId);
    const inbox = await get('manager', '/workflows/inbox');
    const step = inbox.find((i: { taskId: string }) => i.taskId === r.id);
    await post('manager', `/workflows/${r.id}/decisions`, { stepId: step.stepId, decision: 'approve' }, 200);
    await pump.drain(t.tenantId);
    expect((await get('alice', `/tasks/${r.id}`)).state).toBe('closed');
    // Lists ask for many requests' approvals at once; one the user may not see comes back empty.
    const views = await get('alice', `/workflows/by-tasks?ids=${r.id},00000000-0000-4000-8000-000000000000`);
    expect(views[r.id].instance.state).toBe('approved');
    expect(views['00000000-0000-4000-8000-000000000000']).toBeNull();
    await get('alice', '/workflows/by-tasks?ids=not-an-id', 422);
    (globalThis as Record<string, unknown>).__p3Request = r.id;
  });

  it('a second version is reviewed with a diff; one-step rollback restores the previous one; running requests keep theirs', async () => {
    const c = await post('designer', '/studio/apps/cw/changes', { title: 'Rename and add a field' }, 201);
    const current = await get('designer', '/studio/apps/cw/services/purchase');
    const v1 = current.versions.find((v: { status: string }) => v.status === 'published');
    let ch = await post('designer', `/studio/changes/${c.id}/forms`, { code: 'purchase-form', name: 'Purchase', schema: form([{ key: 'supplier', type: 'text', label: { en: 'Supplier' } }]) }, 201);
    const formDiff = ch.items[0].diff;
    expect(formDiff).toEqual([expect.objectContaining({ path: 'schema.fields.supplier', kind: 'added' })]);
    ch = await post('designer', `/studio/changes/${c.id}/services`, {
      code: 'purchase', sysClassName: 'workflow_case', name: 'Purchase order request', nameAr: 'طلب شراء', category: 'Finance',
      formVersionId: ch.items[0].versionId, approvalDefinitionVersionId: v1.approvalDefinitionVersionId,
    }, 201);
    const svcItem = ch.items.find((i: { kind: string }) => i.kind === 'service');
    expect(svcItem.publishedVersionNo).toBe(1);
    expect(svcItem.diff.map((d: { path: string }) => d.path)).toEqual(expect.arrayContaining(['name', 'formVersionId']));
    await post('designer', `/studio/changes/${c.id}/submit`, {}, 200);
    await post('publisher', `/studio/changes/${c.id}/reject`, { comment: '' }, 422);
    await post('publisher', `/studio/changes/${c.id}/reject`, { comment: 'Call it purchase request' }, 200);
    await post('designer', `/studio/changes/${c.id}/reopen`, {}, 200);
    await post('designer', `/studio/changes/${c.id}/submit`, {}, 200);
    await post('publisher', `/studio/changes/${c.id}/publish`, {}, 200);
    expect((await get('alice', '/catalog/services'))[0].name).toBe('Purchase order request');

    await post('designer', '/studio/apps/cw/services/purchase/rollback', {}, 403);
    const rb = await post('publisher', '/studio/apps/cw/services/purchase/rollback', {}, 200);
    expect(rb).toMatchObject({ versionNo: 3, restoredFrom: 1 });
    const svc = (await get('alice', '/catalog/services'))[0];
    expect(svc).toMatchObject({ name: 'Purchase request', versionNo: 3 });
    // The request made on version 1 still shows version 1.
    const old = await get('alice', `/tasks/${(globalThis as Record<string, unknown>).__p3Request}`);
    expect(old.service.versionNo).toBe(1);
    // Nothing published was deleted.
    const hist = await get('auditor', '/studio/apps/cw/services/purchase');
    expect(hist.versions.map((v: { versionNo: number; status: string }) => [v.versionNo, v.status])).toEqual([[3, 'published'], [2, 'retired'], [1, 'retired']]);
  });

  it('every Studio action is audited, append-only, and readable by the auditor', async () => {
    const log = await get('auditor', '/studio/audit?app=cw');
    const actions = log.map((a: { action: string }) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['change_created', 'item_added', 'change_validated', 'test_run', 'change_submitted', 'change_rejected', 'change_published', 'service_rolled_back']));
    expect((await get('auditor', '/studio/audit')).map((a: { action: string }) => a.action)).toContain('role_granted');
    await get('alice', '/studio/audit', 403);
    await expect(pool('app_migrator').query(`DELETE FROM app.studio_audit WHERE tenant_id = $1`, [t.tenantId])).rejects.toMatchObject({ code: '42501' });
    await expect(pool('app_migrator').query(`UPDATE app.studio_audit SET action = 'x' WHERE tenant_id = $1`, [t.tenantId])).rejects.toMatchObject({ code: '42501' });
  });

  it('exports a portable package and imports it into another environment as a change request (Dev -> Test)', async () => {
    const pkg = await get('designer', '/studio/apps/cw/export?services=purchase');
    expect(pkg).toMatchObject({ format: 'unified-portal/studio-package', app: 'cw' });
    expect(JSON.stringify(pkg)).not.toContain(t.groupOps);
    expect(pkg.workflows[0].spec.stages[1].approvers[0]).toEqual({ type: 'group', group: 'Operations' });

    // Environment 2 (a second tenant stands in for the Test environment).
    for (const k of ['admin2', 'designer2', 'publisher2']) oid[k] = await provision(t2, u2[k]!, [t2.companyA]);
    await pool('app_migrator').query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, app_code, valid) VALUES ($1, 'designer', $2, 'cw', tstzrange(now(), now() + interval '30 days')),
              ($1, 'publisher', $3, 'cw', tstzrange(now(), now() + interval '30 days'))`,
      [t2.tenantId, u2.designer2, u2.publisher2],
    );
    // Unknown group in the target: refused with a clear message.
    const broken = JSON.parse(JSON.stringify(pkg).replace('"group":"Operations"', '"group":"Nobody here"'));
    const err = await post('designer2', '/studio/apps/cw/import', { package: broken }, 422);
    expect(err.details[0].message).toMatch(/group 'Nobody here' does not exist/);
    await addToGroup(t2, t2.groupOps, [u2.publisher2!]);
    const imported = await post('designer2', '/studio/apps/cw/import', { package: pkg, title: 'From Dev' }, 201);
    expect(imported).toMatchObject({ origin: 'import', status: 'draft' });
    expect(imported.items.map((i: { kind: string }) => i.kind)).toEqual(['form', 'approval', 'service']);
    await post('designer2', `/studio/changes/${imported.id}/submit`, {}, 200);
    await post('publisher2', `/studio/changes/${imported.id}/publish`, {}, 200);
    // The same package again: nothing changed, so only the service would be new -> forms and workflows are reused.
    const again = await post('designer2', '/studio/apps/cw/import', { package: pkg }, 201);
    expect(again.items.map((i: { kind: string }) => i.kind)).toEqual(['service']);
  });

  it('an expired or revoked design permission stops working', async () => {
    const roles = await get('admin', '/studio/roles');
    const designerGrant = roles.find((r: { userId: string; role: string }) => r.userId === u.designer && r.role === 'designer');
    await post('admin', `/studio/roles/${designerGrant.id}/revoke`, {}, 200);
    await get('designer', '/studio/apps/cw/services', 403);
    await pool('app_migrator').query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, app_code, valid) VALUES ($1, 'designer', $2, 'cw', tstzrange(now() - interval '10 days', now() - interval '1 day'))`,
      [t.tenantId, u.designer],
    );
    await get('designer', '/studio/apps/cw/services', 403);
  });
});
