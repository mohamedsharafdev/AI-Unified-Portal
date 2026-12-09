import { DelegationService } from '../../src/platform/delegation/public-api';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module';
import { WorkflowCaseLifecycle } from '../../src/modules/case-workflow/public-api';
import { ApprovalConsumer } from '../../src/platform/approval/approval.consumer';
import { ApprovalService } from '../../src/platform/approval/public-api';
import { CatalogService } from '../../src/platform/catalog/public-api';
import { loadConfig } from '../../src/platform/shared/config/config';
import { SlaConsumer } from '../../src/platform/sla/sla.consumer';
import { SlaScannerService } from '../../src/platform/sla/sla-scanner.service';
import { SlaService } from '../../src/platform/sla/sla.service';
import { createTestApp, provision, TestIdp } from '../support/app';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { addUsers, asUser, closeDatabase, database } from '../support/engine';
import { EventPump } from '../support/pump';

/**
 * Phase 4 gate (brief sections 6 and 12): Case Workflow end to end over HTTP.
 * Job Change Request and Fish Quotation are loaded from their JSON definitions
 * in Git (definitions/case-workflow) through the Studio, and run through the
 * full lifecycle and its hard cases. Then both services are rebuilt by hand in
 * the Studio in a second tenant, and must define and behave exactly the same.
 */
const root = path.resolve(__dirname, '../..');
const definition = (file: string) => JSON.parse(readFileSync(path.join(root, 'definitions/case-workflow', file), 'utf8'));
const JOB_CHANGE = definition('job-change-request.json');
const FISH = definition('fish-quotation.json');

const PEOPLE = ['requester', 'manager', 'deputy', 'hrbp', 'comp', 'exec', 'hrops', 'itdesk', 'proc', 'fin', 'logi', 'designer', 'publisher', 'other'] as const;
type Who = (typeof PEOPLE)[number];
const GROUPS: Record<string, Who[]> = {
  'HR business partners': ['hrbp', 'comp'],
  'Executive committee': ['exec'],
  'HR operations': ['hrops'],
  'IT service desk': ['itdesk'],
  Procurement: ['proc'],
  Finance: ['fin'],
  Logistics: ['logi'],
};
/** What the requester's Entra ID token carries (optional claims). */
const SSO_PROFILE = { employeeid: 'E-1001', department: 'Sales', jobtitle: 'Sales lead', office_location: 'Jeddah' };

interface World {
  t: TenantFixture;
  idp: TestIdp;
  u: Record<Who, string>;
  oid: Record<Who, string>;
  groups: Record<string, string>;
}

describe('Phase 4 gate: Case Workflow, complete', () => {
  let app: INestApplication;
  let pump: EventPump;
  let scanner: SlaScannerService;
  let A: World; // services loaded from JSON in Git
  let B: World; // services rebuilt by hand in the Studio
  const m = () => pool('app_migrator');
  const api = (p: string) => `/api/v1${p}`;

  const auth = async (w: World, who: Who) => `Bearer ${await w.idp.token(w.oid[who], who === 'requester' ? { claims: SSO_PROFILE } : {})}`;
  const call = async (w: World, who: Who, method: 'get' | 'post' | 'put', p: string, body: unknown, status: number) => {
    let req = request(app.getHttpServer())[method](api(p)).set('Authorization', await auth(w, who));
    if (method === 'post') req = req.set('Idempotency-Key', randomUUID());
    const res = method === 'get' ? await req : await req.send(body as object);
    if (res.status !== status) throw new Error(`${method.toUpperCase()} ${p} as ${who}: expected ${status}, got ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const get = (w: World, who: Who, p: string, status = 200) => call(w, who, 'get', p, undefined, status);
  const post = (w: World, who: Who, p: string, body: unknown, status = 200) => call(w, who, 'post', p, body, status);
  const put = (w: World, who: Who, p: string, body: unknown, status = 200) => call(w, who, 'put', p, body, status);
  const drain = (w: World) => pump.drain(w.t.tenantId);

  /** Loads a JSON definition through the Studio: import as a change request, maker submits, checker publishes. */
  async function load(w: World, pkg: object) {
    const c = await post(w, 'designer', '/studio/apps/cw/import', { package: pkg, title: 'From Git' }, 201);
    await post(w, 'designer', `/studio/changes/${c.id}/submit`, {});
    return post(w, 'publisher', `/studio/changes/${c.id}/publish`, {});
  }

  /** A clean (virus-scanned) file attached to a request, as the attachment service leaves it. */
  async function attach(w: World, taskId: string, status = 'clean'): Promise<string> {
    const { rows } = await m().query(
      `INSERT INTO app.attachment (tenant_id, task_id, file_name, content_type, size_bytes, sha256, storage_key, status, uploaded_by, scanned_at)
       VALUES ($1, $2, 'evidence.pdf', 'application/pdf', 1024, $3, $4, $5, $6, CASE WHEN $5 IN ('clean', 'infected', 'scan_error') THEN now() END) RETURNING id`,
      [w.t.tenantId, taskId, 'a'.repeat(64), `${w.t.tenantId}/${randomUUID()}`, status, w.u.requester],
    );
    return rows[0].id;
  }

  /** Draft, attach the file, submit: how the request page does it. */
  async function submit(w: World, service: string, formData: Record<string, unknown>, fileField: string) {
    const d = await post(w, 'requester', `/catalog/services/${service}/requests`, { formData, submit: false, companyId: w.t.companyA }, 201);
    const file = await attach(w, d.id);
    await put(w, 'requester', `/tasks/${d.id}/draft`, { formData: { ...formData, [fileField]: [file] } });
    const s = await post(w, 'requester', `/tasks/${d.id}/submit`, {});
    await drain(w);
    return s as { id: string; number: string };
  }
  const caseOf = (w: World, who: Who, id: string) => get(w, who, `/case-workflow/cases/${id}`);
  const field = (view: { fields: { key: string }[] }, key: string) => view.fields.find((f) => f.key === key) as unknown as { visible: boolean; editable: boolean; required: boolean; value: unknown };
  const decide = async (w: World, who: Who, id: string, body: Record<string, unknown>, status = 200) => {
    const v = await caseOf(w, who, id);
    expect(v.viewer).toBe('approver');
    const step = v.stages.find((s: { decision: string | null }) => !s.decision);
    const r = await post(w, who, `/case-workflow/cases/${id}/decisions`, { stepId: step.stepId, ...body }, status);
    await drain(w);
    return r;
  };
  const forceStageDue = (w: World, taskId: string) =>
    m().query(
      `UPDATE app.task_sla SET started_at = now() - interval '2 days', warning_at = now() - interval '2 seconds', due_at = now() - interval '1 second'
        WHERE tenant_id = $1 AND task_id = $2 AND scope = 'stage' AND state = 'running'`,
      [w.t.tenantId, taskId],
    );
  const taskTimer = async (w: World, id: string) => (await get(w, 'requester', `/tasks/${id}/sla`)).find((x: { scope: string }) => x.scope === 'task');

  const promotion = { changeType: 'promotion', proposedJobTitle: 'Sales manager', effectiveDate: '2027-01-01', justification: 'Leads the region' };
  const transfer = { changeType: 'transfer', proposedJobTitle: 'Account manager', proposedDepartment: 'Key accounts', effectiveDate: '2027-02-01', justification: 'Team move' };
  const fishOrder = { supplier: 'Red Sea Catch', species: 'hamour', condition: 'fresh', quantityKg: 800, pricePerKg: 95, currency: 'SAR', deliveryDate: '2027-01-10' };

  beforeAll(async () => {
    // IdPs are per tenant (as in production); the app is created once both are known.
    A = await worldLater('cwjson');
    B = await worldLater('cwstudio');
    app = await createTestApp([A.idp, B.idp], [AppModule]);
    for (const w of [A, B]) await finishWorld(w);
    pump = new EventPump();
    new WorkflowCaseLifecycle(pump.registry, app.get(ApprovalService), app.get(CatalogService), new DelegationService()).onModuleInit();
    new ApprovalConsumer(pump.registry, app.get(ApprovalService)).onModuleInit();
    new SlaConsumer(pump.registry, app.get(SlaService)).onModuleInit();
    scanner = new SlaScannerService(database(), loadConfig());
  });
  afterAll(async () => {
    await app?.close();
    await closeDatabase();
    await closePools();
  });

  // World set-up is split: users and IdP first (the app needs the IdPs), then app-level set-up.
  async function worldLater(slug: string): Promise<World> {
    const t = await createTenant(slug);
    const u = (await addUsers(t, [...PEOPLE])) as Record<Who, string>;
    const idp = await TestIdp.create();
    await idp.register(t.tenantId);
    return { t, idp, u, oid: {} as Record<Who, string>, groups: {} };
  }
  async function finishWorld(w: World) {
    const { t, u } = w;
    for (const [name] of Object.entries(GROUPS)) {
      w.groups[name] = (await m().query(`INSERT INTO app.app_group (tenant_id, name) VALUES ($1, $2) ON CONFLICT ON CONSTRAINT app_group_name_uk DO UPDATE SET active = true RETURNING id`, [t.tenantId, name])).rows[0].id;
    }
    for (const p of PEOPLE) {
      const mine = Object.entries(GROUPS).filter(([, ms]) => ms.includes(p)).map(([g]) => w.groups[g]!);
      w.oid[p] = await provision(t, u[p], [t.companyA], mine, p === 'comp' ? ['hr.compensation'] : []);
    }
    await m().query(`UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, u.requester, u.manager]);
    await m().query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, app_code, valid)
       VALUES ($1, 'designer', $2, 'cw', tstzrange(now(), now() + interval '30 days')), ($1, 'publisher', $3, 'cw', tstzrange(now(), now() + interval '30 days'))`,
      [t.tenantId, u.designer, u.publisher],
    );
    // Tenant SLA set-up: a 24x7 calendar (stage SLAs in wall-clock time) and a request SLA of 5 days for Case Workflow.
    const all = [['00:00', '24:00']] as [string, string][];
    await asUser(t, u.designer, async () => {
      const sla = app.get(SlaService);
      const cal = await sla.createCalendar({ code: 'always', name: '24x7', timezone: 'UTC', isDefault: true, workingHours: { mon: all, tue: all, wed: all, thu: all, fri: all, sat: all, sun: all } });
      const def = await sla.createDefinition({ code: 'cw-5d', name: 'Requests 5 days', targetMinutes: 7200, calendarId: cal });
      await sla.addMatrixRule({ sysClassName: 'workflow_case', slaDefinitionId: def });
    }, { roles: ['platform.sla_admin'] });
  }

  describe('A: services loaded from their JSON definitions in Git', () => {
    it('loads both definitions through the Studio (validated, maker-checker)', async () => {
      const jc = await load(A, JOB_CHANGE);
      expect(jc).toMatchObject({ status: 'published', origin: 'import' });
      await load(A, FISH);
      const list = await get(A, 'requester', '/catalog/services');
      expect(list.map((s: { code: string }) => s.code).sort()).toEqual(['fish-quotation', 'job-change']);
    });

    it('auto-fills employee fields from the SSO profile, read-only and never from the client', async () => {
      const svc = await get(A, 'requester', '/catalog/services/job-change');
      const f = (k: string) => svc.fields.find((x: { key: string }) => x.key === k);
      expect(f('requesterName')).toMatchObject({ readOnly: true, value: 'requester' });
      expect(f('employeeId')).toMatchObject({ readOnly: true, value: 'E-1001' });
      expect(f('department').value).toBe('Sales');
      // Fields only approvers fill are not on the requester's form.
      expect(svc.fields.find((x: { key: string }) => x.key === 'proposedSalary').visible).toBe(false);
      const r = await submit(A, 'job-change', { ...promotion, employeeId: 'E-9999', department: 'Board' }, 'supportingDocuments');
      const v = await caseOf(A, 'requester', r.id);
      expect(field(v, 'employeeId').value).toBe('E-1001');
      expect(field(v, 'department').value).toBe('Sales');
      const fish = await get(A, 'requester', '/catalog/services/fish-quotation');
      expect(fish.fields.find((x: { key: string }) => x.key === 'branch').value).toBe('Jeddah');
    });

    it('needs the mandatory attachment, and only clean files of the same request', async () => {
      const noFile = await post(A, 'requester', '/catalog/services/job-change/requests', { formData: promotion, companyId: A.t.companyA }, 422);
      expect(noFile.details.map((e: { field: string }) => e.field)).toContain('supportingDocuments');
      const d = await post(A, 'requester', '/catalog/services/job-change/requests', { formData: promotion, submit: false, companyId: A.t.companyA }, 201);
      const scanning = await attach(A, d.id, 'scanning');
      await put(A, 'requester', `/tasks/${d.id}/draft`, { formData: { ...promotion, supportingDocuments: [scanning] } });
      const e1 = await post(A, 'requester', `/tasks/${d.id}/submit`, {}, 422);
      expect(e1.details[0].message).toMatch(/not ready yet/);
      const other = await post(A, 'requester', '/catalog/services/job-change/requests', { formData: promotion, submit: false, companyId: A.t.companyA }, 201);
      const foreign = await attach(A, other.id);
      await put(A, 'requester', `/tasks/${d.id}/draft`, { formData: { ...promotion, supportingDocuments: [foreign] } });
      expect((await post(A, 'requester', `/tasks/${d.id}/submit`, {}, 422)).details[0].message).toMatch(/does not belong/);
    });

    let jobId: string;
    it('stage-aware fields: the manager must give a recommendation and cannot touch HR fields', async () => {
      const r = await submit(A, 'job-change', promotion, 'supportingDocuments');
      jobId = r.id;
      expect(r.number).toMatch(/^REQ/);
      const v = await caseOf(A, 'manager', jobId);
      expect(v).toMatchObject({ caseState: 'awaiting_approval', viewer: 'approver', stageKey: 'manager' });
      expect(field(v, 'managerRecommendation')).toMatchObject({ visible: true, editable: true, required: true });
      expect(field(v, 'hrGrade')).toMatchObject({ editable: false });
      expect(field(v, 'justification')).toMatchObject({ editable: false, value: 'Leads the region' });
      // Approving without the stage's required field is blocked (also through the generic workflow API).
      const blocked = await decide(A, 'manager', jobId, { decision: 'approve' }, 422);
      expect(blocked.code).toBe('decision_blocked');
      const step = v.stages[0].stepId;
      await post(A, 'manager', `/workflows/${jobId}/decisions`, { stepId: step, decision: 'approve' }, 422);
      const notMine = await decide(A, 'manager', jobId, { decision: 'approve', formData: { hrGrade: 'G7' } }, 422);
      expect(notMine.details[0]).toMatchObject({ field: 'hrGrade', code: 'not_editable' });
      const badValue = await decide(A, 'manager', jobId, { decision: 'approve', formData: { managerRecommendation: 'maybe' } }, 422);
      expect(badValue.details[0].field).toBe('managerRecommendation');
      await decide(A, 'manager', jobId, { decision: 'approve', formData: { managerRecommendation: 'strongly_support' } });
      const after = await caseOf(A, 'requester', jobId);
      expect(after.stages.map((s: { stageKey: string; decision: string | null }) => [s.stageKey, s.decision])).toEqual([['manager', 'approved'], ['hr', null]]);
      expect(after.stages[0]).toMatchObject({ decidedBy: A.u.manager, dueAt: expect.any(String), breached: false });
    });

    it('return to requester: SLA pauses, the requester corrects, and the flow resumes at HR (onReturn = resume)', async () => {
      await decide(A, 'hrbp', jobId, { decision: 'return', comment: 'Please attach the appraisal' });
      let v = await caseOf(A, 'requester', jobId);
      expect(v).toMatchObject({ caseState: 'returned', viewer: 'requester' });
      expect((await taskTimer(A, jobId)).state).toBe('paused');
      // Only the requester resubmits, and approver-only fields keep their values.
      await post(A, 'manager', `/case-workflow/cases/${jobId}/resubmit`, { formData: {} }, 403);
      const file = (await caseOf(A, 'requester', jobId)).fields.find((f: { key: string }) => f.key === 'supportingDocuments').value;
      await post(A, 'requester', `/case-workflow/cases/${jobId}/resubmit`, { formData: { ...promotion, justification: 'Leads the region; appraisal attached', supportingDocuments: file } });
      await drain(A);
      v = await caseOf(A, 'hrbp', jobId);
      expect(v).toMatchObject({ caseState: 'awaiting_approval', stageKey: 'hr' });
      expect(field(v, 'managerRecommendation').value).toBe('strongly_support');
      expect(field(v, 'justification').value).toMatch(/appraisal attached/);
      expect((await taskTimer(A, jobId)).state).toBe('running');
      expect(v.stages.map((s: { stageKey: string; round: number }) => [s.stageKey, s.round])).toEqual([['manager', 1], ['hr', 1], ['hr', 2]]);
    });

    it('field security by role: only HR compensation sees the salary', async () => {
      const hr = await caseOf(A, 'hrbp', jobId);
      // Editable at the stage, so the stage's approver can fill it even without the role.
      expect(field(hr, 'proposedSalary')).toMatchObject({ visible: true, editable: true });
      await decide(A, 'comp', jobId, { decision: 'approve', formData: { hrGrade: 'G7', proposedSalary: 21000, hrNotes: 'Budgeted' } });
      const exec = await caseOf(A, 'exec', jobId);
      expect(exec.stageKey).toBe('director');
      expect(field(exec, 'hrGrade').value).toBe('G7');
      expect(field(exec, 'proposedSalary').visible).toBe(false);
      expect(field(exec, 'proposedSalary')).not.toHaveProperty('value');
      const mine = await caseOf(A, 'requester', jobId);
      expect(mine.viewer).toBe('reader');
      expect(field(mine, 'proposedSalary').visible).toBe(false);
      // The generic task API redacts the same way.
      const raw = await get(A, 'requester', `/tasks/${jobId}`);
      expect(raw.request.formData).not.toHaveProperty('proposedSalary');
      expect(raw.request.formData.hrGrade).toBe('G7');
      expect((await caseOf(A, 'comp', jobId)).fields.find((f: { key: string }) => f.key === 'proposedSalary').value).toBe(21000);
      // A stranger cannot open the request at all.
      await get(A, 'other', `/case-workflow/cases/${jobId}`, 404);
    });

    it('a per-stage mandatory comment, then fulfilment tasks; the request closes when they are done', async () => {
      await decide(A, 'exec', jobId, { decision: 'approve' }, 422);
      await decide(A, 'exec', jobId, { decision: 'approve', comment: 'Well deserved' });
      let v = await caseOf(A, 'requester', jobId);
      expect(v.caseState).toBe('fulfilment');
      expect(v.task.state).toBe('in_progress');
      // A promotion needs the HR record only; the IT access task is for transfers.
      expect(v.fulfilment.map((f: { itemKey: string; state: string }) => [f.itemKey, f.state])).toEqual([['hr_record', 'open']]);
      const ful = v.fulfilment[0];
      expect(ful.number).toMatch(/^FUL/);
      expect(ful.assignmentGroupId).toBe(A.groups['HR operations']);
      // Child tasks are work for the team, not requests of the requester.
      const mine = await get(A, 'requester', '/tasks/mine');
      expect(mine.items.map((i: { id: string }) => i.id)).not.toContain(ful.taskId);
      const todo = await get(A, 'hrops', '/tasks/todo');
      expect(todo.items.map((i: { id: string }) => i.id)).toContain(ful.taskId);
      await post(A, 'itdesk', `/case-workflow/fulfilment/${ful.taskId}/complete`, { outcome: 'done' }, 404);
      await post(A, 'hrops', `/case-workflow/fulfilment/${ful.taskId}/complete`, { outcome: 'not_done' }, 422);
      await post(A, 'hrops', `/case-workflow/fulfilment/${ful.taskId}/complete`, { outcome: 'done', note: 'Record updated' });
      await drain(A);
      v = await caseOf(A, 'requester', jobId);
      expect(v).toMatchObject({ caseState: 'closed' });
      expect(v.task.state).toBe('closed');
      expect(v.fulfilment[0]).toMatchObject({ outcome: 'done', completedBy: A.u.hrops, state: 'closed' });
      await post(A, 'hrops', `/case-workflow/fulfilment/${ful.taskId}/complete`, { outcome: 'done' }, 409);
    });

    it('a transfer skips the executive stage and opens both fulfilment tasks', async () => {
      const r = await submit(A, 'job-change', transfer, 'supportingDocuments');
      await decide(A, 'manager', r.id, { decision: 'approve', formData: { managerRecommendation: 'support' } });
      await decide(A, 'hrbp', r.id, { decision: 'approve', formData: { hrGrade: 'G5' } });
      const v = await caseOf(A, 'requester', r.id);
      expect(v.stages.map((s: { stageKey: string }) => s.stageKey)).toEqual(['manager', 'hr']);
      expect(v.fulfilment.map((f: { itemKey: string }) => f.itemKey)).toEqual(['hr_record', 'it_access']);
      for (const [who, i] of [['itdesk', 1], ['hrops', 0]] as const) {
        await post(A, who, `/case-workflow/fulfilment/${v.fulfilment[i].taskId}/complete`, { outcome: i ? 'not_done' : 'done', note: 'n' });
        await drain(A);
        expect((await caseOf(A, 'requester', r.id)).caseState).toBe(i ? 'fulfilment' : 'closed');
      }
    });

    it('rejection closes the request with no fulfilment', async () => {
      const r = await submit(A, 'job-change', promotion, 'supportingDocuments');
      await decide(A, 'manager', r.id, { decision: 'reject' }, 422);
      await decide(A, 'manager', r.id, { decision: 'reject', comment: 'Not this cycle' });
      const v = await caseOf(A, 'requester', r.id);
      expect(v).toMatchObject({ caseState: 'closed', fulfilment: [] });
      expect(v.task.state).toBe('closed');
    });

    it('separation of duties: no one approves their own request, not even through a delegate', async () => {
      // The manager delegates to the requester while away: the requester still cannot decide their own request.
      const now = Date.now();
      const del = await post(A, 'manager', '/delegations', { delegateId: A.u.requester, validFrom: new Date(now - 60_000).toISOString(), validTo: new Date(now + 3_600_000).toISOString() }, 201);
      const r = await submit(A, 'job-change', promotion, 'supportingDocuments');
      expect((await caseOf(A, 'requester', r.id)).viewer).not.toBe('approver');
      const step = (await caseOf(A, 'manager', r.id)).stages[0].stepId;
      await post(A, 'requester', `/case-workflow/cases/${r.id}/decisions`, { stepId: step, decision: 'approve', formData: { managerRecommendation: 'support' } }, 409);
      await request(app.getHttpServer()).delete(api(`/delegations/${del.id}`)).set('Authorization', await auth(A, 'manager')).expect((r) => expect(r.status).toBeLessThan(300));
      // A time-boxed delegate acts for the absent manager, recorded as on behalf of.
      await post(A, 'manager', '/delegations', { delegateId: A.u.deputy, validFrom: new Date(now - 60_000).toISOString(), validTo: new Date(now + 3_600_000).toISOString(), reason: 'Leave' }, 201);
      await decide(A, 'deputy', r.id, { decision: 'approve', formData: { managerRecommendation: 'support' } });
      const v = await caseOf(A, 'requester', r.id);
      expect(v.stages[0]).toMatchObject({ decision: 'approved', decidedBy: A.u.deputy, onBehalfOf: A.u.manager });
    });

    it('absent approver: a breached stage SLA escalates to HR', async () => {
      const r = await submit(A, 'job-change', promotion, 'supportingDocuments');
      await forceStageDue(A, r.id);
      await scanner.scanAll();
      await drain(A);
      const v = await caseOf(A, 'hrbp', r.id);
      expect(v).toMatchObject({ viewer: 'approver', stageKey: 'manager' });
      expect(v.stages[0].breached).toBe(true);
      expect(v.stages[0].assignees).toEqual(expect.arrayContaining([A.u.manager, A.u.hrbp, A.u.comp]));
      await decide(A, 'hrbp', r.id, { decision: 'approve', formData: { managerRecommendation: 'support' } });
      expect((await caseOf(A, 'requester', r.id)).stages[0].decidedBy).toBe(A.u.hrbp);
    });

    it('a new version applies to new requests only; running ones keep their form and workflow', async () => {
      const running = await submit(A, 'job-change', promotion, 'supportingDocuments');
      const before = await get(A, 'requester', `/tasks/${running.id}`);
      const v2 = JSON.parse(JSON.stringify(JOB_CHANGE));
      v2.forms[0].schema.fields.push({ key: 'costCentre', type: 'text', label: { en: 'Cost centre', ar: 'مركز التكلفة' }, required: true });
      v2.workflows[0].spec.stages = v2.workflows[0].spec.stages.filter((s: { key: string }) => s.key !== 'director');
      await load(A, v2);
      const newer = await submit(A, 'job-change', { ...promotion, costCentre: 'CC-1' }, 'supportingDocuments');
      const n = await get(A, 'requester', `/tasks/${newer.id}`);
      expect(n.service.versionNo).toBe(before.service.versionNo + 1);
      const old = await get(A, 'requester', `/tasks/${running.id}`);
      expect(old.service.versionNo).toBe(before.service.versionNo);
      expect(old.form.fields.map((f: { key: string }) => f.key)).not.toContain('costCentre');
      // The running request still goes to the executive stage of its own version.
      await decide(A, 'manager', running.id, { decision: 'approve', formData: { managerRecommendation: 'support' } });
      await decide(A, 'hrbp', running.id, { decision: 'approve', formData: { hrGrade: 'G6' } });
      expect((await caseOf(A, 'exec', running.id)).stageKey).toBe('director');
      await decide(A, 'manager', newer.id, { decision: 'approve', formData: { managerRecommendation: 'support' } });
      await decide(A, 'hrbp', newer.id, { decision: 'approve', formData: { hrGrade: 'G6' } });
      expect((await caseOf(A, 'requester', newer.id)).caseState).toBe('fulfilment');
      // Back to the definition in Git for the comparison with the Studio-built services.
      await post(A, 'publisher', '/studio/apps/cw/services/job-change/rollback', {});
    });

    it('Fish Quotation: a large order needs Finance; procurement negotiates; a return does not pause its SLA', async () => {
      const big = await submit(A, 'fish-quotation', fishOrder, 'quotationFile');
      await decide(A, 'manager', big.id, { decision: 'approve' });
      let v = await caseOf(A, 'proc', big.id);
      expect(v.stageKey).toBe('procurement');
      expect(field(v, 'budgetCode').editable).toBe(false);
      await decide(A, 'proc', big.id, { decision: 'approve' }, 422);
      await decide(A, 'proc', big.id, { decision: 'return', comment: 'Confirm delivery date' });
      expect((await taskTimer(A, big.id)).state).toBe('running');
      const file = field(await caseOf(A, 'requester', big.id), 'quotationFile').value;
      await post(A, 'requester', `/case-workflow/cases/${big.id}/resubmit`, { formData: { ...fishOrder, deliveryDate: '2027-01-12', quotationFile: file } });
      await drain(A);
      await decide(A, 'proc', big.id, { decision: 'approve', formData: { negotiatedPricePerKg: 88, procurementNotes: 'Agreed 88' } });
      v = await caseOf(A, 'fin', big.id);
      expect(v.stageKey).toBe('finance');
      await decide(A, 'fin', big.id, { decision: 'approve', formData: { budgetCode: 'bad' } }, 422);
      await decide(A, 'fin', big.id, { decision: 'approve', formData: { budgetCode: 'FD-2027' } });
      v = await caseOf(A, 'requester', big.id);
      expect(v.caseState).toBe('fulfilment');
      expect(v.fulfilment.map((f: { itemKey: string }) => f.itemKey)).toEqual(['purchase_order', 'receive_delivery']);

      const small = await submit(A, 'fish-quotation', { ...fishOrder, quantityKg: 100 }, 'quotationFile');
      await decide(A, 'manager', small.id, { decision: 'approve' });
      await decide(A, 'proc', small.id, { decision: 'approve', formData: { negotiatedPricePerKg: 90 } });
      expect((await caseOf(A, 'requester', small.id)).stages.map((s: { stageKey: string }) => s.stageKey)).toEqual(['branch_manager', 'procurement']);
    });

    it('cancelling a request ends it as cancelled', async () => {
      const r = await submit(A, 'fish-quotation', fishOrder, 'quotationFile');
      await post(A, 'requester', `/tasks/${r.id}/cancel`, {});
      await drain(A);
      const v = await caseOf(A, 'requester', r.id);
      expect(v.caseState).toBe('cancelled');
      expect(v.task.state).toBe('cancelled');
    });
  });

  describe('B: the same services rebuilt by hand in the Studio', () => {
    /** What a designer does in the Studio screens: one change request with the form, the workflow and the service, picking groups from lists. */
    async function build(w: World, pkg: typeof JOB_CHANGE) {
      const idOf = (node: unknown): unknown =>
        Array.isArray(node)
          ? node.map(idOf)
          : node && typeof node === 'object'
            ? Object.fromEntries(
                Object.entries(node).map(([k, v]) =>
                  k === 'group' ? ['groupId', w.groups[v as string]] : k === 'assignToGroup' ? ['assignToGroupId', w.groups[v as string]] : [k, idOf(v)],
                ),
              )
            : node;
      const c = await post(w, 'designer', '/studio/apps/cw/changes', { title: `Build ${pkg.services[0].name}` }, 201);
      let ch = await post(w, 'designer', `/studio/changes/${c.id}/forms`, { code: pkg.forms[0].code, name: pkg.forms[0].name, schema: pkg.forms[0].schema }, 201);
      const formVersionId = ch.items.find((i: { kind: string }) => i.kind === 'form').versionId;
      ch = await post(w, 'designer', `/studio/changes/${c.id}/workflows`, { code: pkg.workflows[0].code, name: pkg.workflows[0].name, spec: idOf(pkg.workflows[0].spec) }, 201);
      const approvalDefinitionVersionId = ch.items.find((i: { kind: string }) => i.kind === 'approval').versionId;
      const s = pkg.services[0];
      await post(w, 'designer', `/studio/changes/${c.id}/services`, {
        code: s.code, sysClassName: s.sysClassName, name: s.name, nameAr: s.nameAr, description: s.description, descriptionAr: s.descriptionAr,
        category: s.category, categoryAr: s.categoryAr, keywords: s.keywords,
        defaultPriority: s.defaultPriority, typeSettings: idOf(s.typeSettings), formVersionId, approvalDefinitionVersionId,
        payload: { audience: s.audience, active: true },
      }, 201);
      const val = await post(w, 'designer', `/studio/changes/${c.id}/validate`, {});
      expect(val).toMatchObject({ ok: true, issues: [] });
      // Test run before publishing: a promotion goes to all three stages.
      await post(w, 'designer', `/studio/changes/${c.id}/submit`, {});
      await post(w, 'publisher', `/studio/changes/${c.id}/publish`, {});
    }
    const normalise = (pkg: Record<string, unknown>) => ({ ...pkg, exportedAt: undefined, source: undefined });

    it('defines exactly the same services as the JSON in Git', async () => {
      await build(B, JOB_CHANGE);
      await build(B, FISH);
      for (const [pkg, code] of [[JOB_CHANGE, 'job-change'], [FISH, 'fish-quotation']] as const) {
        const fromStudio = await get(B, 'designer', `/studio/apps/cw/export?services=${code}`);
        const fromGit = await get(A, 'designer', `/studio/apps/cw/export?services=${code}`);
        expect(normalise(fromStudio)).toEqual(normalise(fromGit));
        // And the export is the definition in Git, with the engine's defaults filled in.
        expect(fromGit.services[0]).toMatchObject({ ...pkg.services[0] });
      }
    });

    /** The same script in both tenants; the transcripts must match. */
    async function script(w: World) {
      const out: unknown[] = [];
      const snap = async (id: string) => {
        const v = await caseOf(w, 'requester', id);
        out.push([v.caseState, v.task.state, v.stages.map((s: { stageKey: string; round: number; decision: string | null }) => [s.stageKey, s.round, s.decision]), v.fulfilment.map((f: { itemKey: string; state: string; outcome: string | null }) => [f.itemKey, f.state, f.outcome]), v.fields.filter((f: { visible: boolean }) => f.visible).map((f: { key: string }) => f.key)]);
        return v;
      };
      const j = await submit(w, 'job-change', promotion, 'supportingDocuments');
      out.push((await decide(w, 'manager', j.id, { decision: 'approve' }, 422)).code);
      await decide(w, 'manager', j.id, { decision: 'approve', formData: { managerRecommendation: 'support' } });
      await decide(w, 'hrbp', j.id, { decision: 'return', comment: 'More' });
      await snap(j.id);
      const file = field(await caseOf(w, 'requester', j.id), 'supportingDocuments').value;
      await post(w, 'requester', `/case-workflow/cases/${j.id}/resubmit`, { formData: { ...promotion, supportingDocuments: file } });
      await drain(w);
      await decide(w, 'comp', j.id, { decision: 'approve', formData: { hrGrade: 'G6', proposedSalary: 18000 } });
      out.push((await decide(w, 'exec', j.id, { decision: 'approve' }, 422)).code);
      await decide(w, 'exec', j.id, { decision: 'approve', comment: 'OK' });
      const v = await snap(j.id);
      await post(w, 'hrops', `/case-workflow/fulfilment/${v.fulfilment[0].taskId}/complete`, { outcome: 'done' });
      await drain(w);
      await snap(j.id);
      const t = await submit(w, 'job-change', transfer, 'supportingDocuments');
      await decide(w, 'manager', t.id, { decision: 'approve', formData: { managerRecommendation: 'support' } });
      await decide(w, 'hrbp', t.id, { decision: 'approve', formData: { hrGrade: 'G5' } });
      await snap(t.id);
      const f = await submit(w, 'fish-quotation', fishOrder, 'quotationFile');
      await decide(w, 'manager', f.id, { decision: 'approve' });
      await decide(w, 'proc', f.id, { decision: 'approve', formData: { negotiatedPricePerKg: 90 } });
      await decide(w, 'fin', f.id, { decision: 'reject', comment: 'Over budget' });
      await snap(f.id);
      const s = await submit(w, 'fish-quotation', { ...fishOrder, quantityKg: 10, species: 'other', speciesOther: 'Kingfish' }, 'quotationFile');
      await forceStageDue(w, s.id);
      await scanner.scanAll();
      await drain(w);
      await decide(w, 'proc', s.id, { decision: 'approve' });
      await decide(w, 'proc', s.id, { decision: 'approve', formData: { negotiatedPricePerKg: 90 } });
      await snap(s.id);
      return out;
    }

    it('behaves identically: the same script gives the same result in both', async () => {
      const fromGit = await script(A);
      const fromStudio = await script(B);
      expect(fromStudio).toEqual(fromGit);
      expect(fromGit.length).toBe(8);
    });
  });
});
