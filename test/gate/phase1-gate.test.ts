import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module';
import { ApprovalConsumer } from '../../src/platform/approval/approval.consumer';
import { ApprovalService } from '../../src/platform/approval/public-api';
import { NotificationConsumer } from '../../src/platform/notification/notification.consumer';
import { NotificationService } from '../../src/platform/notification/public-api';
import { SlaConsumer } from '../../src/platform/sla/sla.consumer';
import { SlaService } from '../../src/platform/sla/public-api';
import { createTestApp, provision, TestIdp } from '../support/app';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { DummyTypeModule } from '../support/dummy-type.module';
import { addUsers, asUser, closeDatabase } from '../support/engine';
import { EventPump } from '../support/pump';

/**
 * Phase 1 gate (brief section 13): the shared engines run end to end against
 * a test-only task type that the platform has never heard of, through the real
 * API modules, and no engine source mentions any task type.
 */
describe('Phase 1 gate: engines are type-agnostic', () => {
  it('no platform source refers to a concrete task class or extension table', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk('src/platform');
    const offenders = files.filter((f) => {
      const src = readFileSync(f, 'utf8');
      // A literal class name compared with sys_class_name, or a known class / extension table by name.
      return /sys_class_name\s*(=|IN)\s*'/.test(src) || /\b(test_dummy|test_other|itsm_|crm_|cts_|workflow_case|case_task)\w*/.test(src);
    });
    expect(offenders).toEqual([]);
  });
});

describe('Phase 1 gate: a request runs through every engine over HTTP (test_dummy type)', () => {
  let app: INestApplication;
  let idp: TestIdp;
  let t: TenantFixture;
  let u: Record<string, string>;
  let pump: EventPump;
  const oid: Record<string, string> = {};
  const token = async (who: string) => `Bearer ${await idp.token(oid[who]!)}`;
  const http = () => request(app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;
  const post = async (who: string, path: string, body: unknown, expectStatus: number) =>
    (await http().post(api(path)).set('Authorization', await token(who)).set('Idempotency-Key', randomUUID()).send(body as object).expect(expectStatus)).body;
  const get = async (who: string, path: string, expectStatus = 200, lang = 'en') =>
    (await http().get(api(path)).set('Authorization', await token(who)).set('Accept-Language', lang).expect(expectStatus)).body;

  beforeAll(async () => {
    t = await createTenant('gate');
    u = await addUsers(t, ['author', 'publisher', 'approver', 'manager']);
    idp = await TestIdp.create();
    await idp.register(t.tenantId);
    oid.alice = await provision(t, t.alice, [t.companyA]);
    oid.carol = await provision(t, t.carol, [t.companyB]);
    oid.author = await provision(t, u.author!, [t.companyA], [], ['platform.catalog_admin', 'platform.notification_admin']);
    oid.publisher = await provision(t, u.publisher!, [t.companyA], [], ['platform.catalog_admin']);
    oid.approver = await provision(t, u.approver!, [t.companyA]);
    await pool('app_migrator').query(`UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.alice, u.approver]);

    app = await createTestApp([idp], [AppModule, DummyTypeModule]);

    // Definitions the Studio will manage in Phase 3: set here through the engine services.
    const approvals = app.get(ApprovalService);
    const sla = app.get(SlaService);
    const admin = { roles: ['platform.catalog_admin', 'platform.sla_admin'] };
    const all = [['00:00', '24:00']] as [string, string][];
    await asUser(t, u.author!, async () => {
      const cal = await sla.createCalendar({ code: 'cal', name: '24x7', timezone: 'Asia/Riyadh', isDefault: true, workingHours: { mon: all, tue: all, wed: all, thu: all, fri: all, sat: all, sun: all } });
      const def = await sla.createDefinition({ code: 'std', name: 'Standard', targetMinutes: 480, calendarId: cal });
      await sla.addMatrixRule({ sysClassName: 'test_dummy', slaDefinitionId: def });
    }, admin);
    const flow = await asUser(t, u.author!, () => approvals.createDefinitionVersion('gate-flow', 'Gate flow', {
      stages: [
        { key: 'mgr', name: 'Manager', approvers: [{ type: 'manager_of_requester' }], slaMinutes: 60, condition: 'amount > 100' },
        { key: 'ops', name: 'Operations', approvers: [{ type: 'user', userId: u.publisher }] },
      ],
    }), admin);
    await asUser(t, u.publisher!, () => approvals.publishDefinitionVersion(flow.versionId), admin);
    (globalThis as Record<string, unknown>).__gateFlow = flow.versionId;

    pump = new EventPump();
    new SlaConsumer(pump.registry, app.get(SlaService)).onModuleInit();
    new ApprovalConsumer(pump.registry, approvals).onModuleInit();
    new NotificationConsumer(pump.registry, app.get(NotificationService)).onModuleInit();
  });
  afterAll(async () => {
    await app?.close();
    await closeDatabase();
    await closePools();
  });

  it('publishes a service with maker-checker over HTTP', async () => {
    const form = await post('author', '/admin/catalog/forms', {
      code: 'gate-form', name: 'Gate form',
      schema: { fields: [
        { key: 'item', type: 'text', label: { en: 'Item', ar: 'الصنف' }, required: true },
        { key: 'amount', type: 'number', label: { en: 'Amount' }, required: true, min: 0 },
      ] },
    }, 201);
    await post('author', `/admin/catalog/forms/versions/${form.versionId}/publish`, {}, 403);
    await post('publisher', `/admin/catalog/forms/versions/${form.versionId}/publish`, {}, 200);
    const svc = await post('author', '/admin/catalog/services', {
      code: 'gate-svc', sysClassName: 'test_dummy', name: 'Gate service', nameAr: 'خدمة البوابة', category: 'Gate',
      formVersionId: form.versionId, approvalDefinitionVersionId: (globalThis as Record<string, unknown>).__gateFlow,
    }, 201);
    await post('publisher', `/admin/catalog/services/versions/${svc.versionId}/publish`, {}, 200);
    await http().put(api('/admin/catalog/services/gate-svc/audience')).set('Authorization', await token('author')).set('Idempotency-Key', randomUUID())
      .send([{ kind: 'company', companyId: t.companyA }]).expect(200);
    await post('alice', '/admin/catalog/forms', { code: 'x', name: 'x', schema: { fields: [] } }, 403);
    await post('author', '/admin/notification-templates', {
      code: 'gate-approval', eventType: 'approval.step_opened.v1', channel: 'email', recipients: ['approvers'],
      bodies: [{ locale: 'en', subject: 'Approve {{ task.number }}', body: '<p>{{ task.short_description }}</p>' }],
    }, 201);
  });

  it('runs a request from catalog to approval, SLA, notification, search and closure of the approval', async () => {
    const list = await get('alice', '/catalog/services', 200, 'ar');
    expect(list.map((s: { code: string; name: string }) => [s.code, s.name])).toEqual([['gate-svc', 'خدمة البوابة']]);
    expect(await get('carol', '/catalog/services')).toEqual([]);

    await post('alice', '/catalog/services/gate-svc/requests', { formData: { item: 'Monitor' } }, 422);
    const created = await post('alice', '/catalog/services/gate-svc/requests', { formData: { item: 'Monitor', amount: 250 } }, 201);
    expect(created.number).toMatch(/^TST\d+$/);
    expect(created.state).toBe('open');

    await pump.drain(t.tenantId);
    const inbox = await get('approver', '/workflows/inbox');
    const item = inbox.find((i: { taskId: string }) => i.taskId === created.id);
    expect(item).toBeDefined();
    const timers = await get('alice', `/tasks/${created.id}/sla`);
    expect(timers.map((x: { scope: string }) => x.scope).sort()).toEqual(['stage', 'task']);
    const mails = await pool('app_migrator').query(`SELECT recipient_id, subject FROM app.notification_message WHERE task_id = $1`, [created.id]);
    expect(mails.rows).toEqual([{ recipient_id: u.approver, subject: `Approve ${created.number}` }]);

    const found = await get('alice', `/search?q=${encodeURIComponent('monitor')}`);
    expect(found.services).toEqual([]);
    const byName = await get('alice', `/search?q=Gate`);
    expect(byName.services.map((s: { code: string }) => s.code)).toEqual(['gate-svc']);
    const byNumber = await get('alice', `/search?q=${created.number}`);
    expect(byNumber.tasks.items.map((x: { id: string }) => x.id)).toEqual([created.id]);
    expect((await get('carol', `/search?q=${created.number}`)).tasks.items).toEqual([]);
    await get('carol', `/tasks/${created.id}`, 404);

    await post('approver', `/workflows/${created.id}/decisions`, { stepId: item.stepId, decision: 'approve', comment: 'ok' }, 200);
    await pump.drain(t.tenantId);
    const ops = (await get('publisher', '/workflows/inbox')).find((i: { taskId: string }) => i.taskId === created.id);
    await post('publisher', `/workflows/${created.id}/decisions`, { stepId: ops.stepId, decision: 'approve' }, 200);
    await pump.drain(t.tenantId);
    const wf = await get('alice', `/workflows/${created.id}`);
    expect(wf.instance.state).toBe('approved');
    const after = await get('alice', `/tasks/${created.id}/sla`);
    expect(after.filter((x: { scope: string }) => x.scope === 'stage').every((x: { state: string }) => x.state === 'met')).toBe(true);
    expect(after.filter((x: { scope: string }) => x.scope === 'stage')).toHaveLength(1); // the Operations stage has no SLA

    const mine = await get('alice', '/tasks/mine?filter=open');
    expect(mine.items.map((x: { id: string }) => x.id)).toContain(created.id);
    const classes = await get('alice', '/admin/classes');
    expect(classes.find((c: { sysClassName: string }) => c.sysClassName === 'test_dummy').handlerInstalled).toBe(true);
  });

  it('skips the approval stage when its condition is false, and the requester can cancel', async () => {
    const small = await post('alice', '/catalog/services/gate-svc/requests', { formData: { item: 'Mouse', amount: 20 } }, 201);
    await pump.drain(t.tenantId);
    // Manager stage skipped (amount <= 100): the request goes straight to operations.
    expect((await get('approver', '/workflows/inbox')).map((i: { taskId: string }) => i.taskId)).not.toContain(small.id);
    expect((await get('publisher', '/workflows/inbox')).map((i: { taskId: string }) => i.taskId)).toContain(small.id);
    const big = await post('alice', '/catalog/services/gate-svc/requests', { formData: { item: 'Desk', amount: 900 } }, 201);
    await post('carol', `/tasks/${big.id}/cancel`, {}, 404);
    const cancelled = await post('alice', `/tasks/${big.id}/cancel`, {}, 200);
    expect(cancelled.state).toBe('cancelled');
  });
});
