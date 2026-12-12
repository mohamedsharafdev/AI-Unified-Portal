import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module';
import { createTestApp, provision, TestIdp } from '../support/app';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { addUsers, closeDatabase } from '../support/engine';

/**
 * Approval scenarios: a named approval that services link to. A shared one serves every
 * app and only a Studio admin changes it; the scenarios list shows which services use it
 * and which are on an older version; one call opens a change that moves them to the latest.
 */
describe('Approval scenarios', () => {
  let app: INestApplication;
  let idp: TestIdp;
  let t: TenantFixture;
  let u: Record<string, string>;
  const oid: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (path: string) => `/api/v1${path}`;
  const auth = async (who: string) => `Bearer ${await idp.token(oid[who]!)}`;
  const post = async (who: string, path: string, body: unknown, status: number) => {
    const res = await http().post(api(path)).set('Authorization', await auth(who)).set('Idempotency-Key', randomUUID()).send(body as object);
    if (res.status !== status) throw new Error(`POST ${path} as ${who}: expected ${status}, got ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const get = async (who: string, path: string, status = 200) => (await http().get(api(path)).set('Authorization', await auth(who)).expect(status)).body;
  const year = () => new Date(Date.now() + 200 * 86_400_000).toISOString();
  const spec = (name: string) => ({ stages: [{ key: 'manager', name, approvers: [{ type: 'manager_of_requester' }], slaMinutes: 480 }] });
  const form = { fields: [{ key: 'item', type: 'text', label: { en: 'Item' }, required: true, maxLength: 200 }] };

  beforeAll(async () => {
    t = await createTenant('scenarios');
    u = await addUsers(t, ['admin', 'designer', 'publisher', 'manager']);
    idp = await TestIdp.create();
    await idp.register(t.tenantId);
    for (const k of ['admin', 'designer', 'publisher', 'manager']) oid[k] = await provision(t, u[k]!, [t.companyA]);
    await pool('app_migrator').query(`UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, u.designer, u.manager]);
    await pool('app_migrator').query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, valid) VALUES ($1, 'admin', $2, tstzrange(now(), now() + interval '300 days'))`,
      [t.tenantId, u.admin],
    );
    app = await createTestApp([idp], [AppModule]);
    await post('admin', '/studio/roles', { role: 'designer', userId: u.designer, appCode: 'cw', validUntil: year() }, 201);
    await post('admin', '/studio/roles', { role: 'publisher', userId: u.publisher, appCode: 'cw', validUntil: year() }, 201);
  });
  afterAll(async () => {
    await app?.close();
    await closeDatabase();
    await closePools();
  });

  it('a Studio admin creates a shared scenario; a designer cannot create or change one', async () => {
    const c = await post('designer', '/studio/apps/cw/changes', { title: 'Try a shared one' }, 201);
    await post('designer', `/studio/changes/${c.id}/workflows`, { code: 'manager-only', name: 'Manager only', spec: spec('Manager'), shared: true }, 403);
    await post('designer', `/studio/changes/${c.id}/withdraw`, {}, 200);

    const a = await post('admin', '/studio/apps/cw/changes', { title: 'New approval scenario: Manager only' }, 201);
    const ch = await post('admin', `/studio/changes/${a.id}/workflows`, { code: 'manager-only', name: 'Manager only', spec: spec('Line manager'), shared: true }, 201);
    expect(ch.items[0]).toMatchObject({ kind: 'approval', code: 'manager-only' });
    await post('admin', `/studio/changes/${a.id}/submit`, {}, 200);
    await post('publisher', `/studio/changes/${a.id}/publish`, {}, 200);

    // Shared: it belongs to no app, and the designer sees it among the app's workflows.
    const flows = await get('designer', '/studio/apps/cw/workflows');
    expect(flows.find((f: { code: string }) => f.code === 'manager-only')).toMatchObject({ shared: true, appCode: null, status: 'published', versionNo: 1 });
    // The designer cannot start a new version of it.
    const d = await post('designer', '/studio/apps/cw/changes', { title: 'Change it' }, 201);
    const refused = await post('designer', `/studio/changes/${d.id}/workflows`, { code: 'manager-only', name: 'Manager only', spec: spec('Boss') }, 403);
    expect(refused.code).toBe('shared_scenario_admin_only');
    await post('designer', `/studio/changes/${d.id}/withdraw`, {}, 200);
  });

  let serviceCode: string;

  it('services link to the scenario; the list shows where it is used', async () => {
    const flows = await get('designer', '/studio/apps/cw/workflows');
    const v1 = flows.find((f: { code: string }) => f.code === 'manager-only');
    const c = await post('designer', '/studio/apps/cw/changes', { title: 'Two services' }, 201);
    let ch = await post('designer', `/studio/changes/${c.id}/forms`, { code: 'item-form', name: 'Item', schema: form }, 201);
    const formId = ch.items.find((i: { kind: string }) => i.kind === 'form').versionId;
    for (const code of ['chairs', 'desks']) {
      ch = await post('designer', `/studio/changes/${c.id}/services`, {
        code, sysClassName: 'workflow_case', name: code === 'chairs' ? 'Chairs' : 'Desks', category: 'Office',
        formVersionId: formId, approvalDefinitionVersionId: v1.id, payload: { audience: [{ kind: 'everyone' }] },
      }, 201);
    }
    await post('designer', `/studio/changes/${c.id}/submit`, {}, 200);
    await post('publisher', `/studio/changes/${c.id}/publish`, {}, 200);
    serviceCode = 'chairs';

    const list = await get('designer', '/studio/scenarios');
    const s = list.find((x: { code: string }) => x.code === 'manager-only');
    expect(s).toMatchObject({ name: 'Manager only', shared: true, canEdit: false, published: { versionNo: 1, stages: [{ name: 'Line manager' }] } });
    expect(s.usedBy.map((x: { code: string; latest: boolean }) => [x.code, x.latest])).toEqual([['chairs', true], ['desks', true]]);
    expect((await get('admin', '/studio/scenarios')).find((x: { code: string }) => x.code === 'manager-only').canEdit).toBe(true);
  });

  it('after a new version, services on the old one are listed and moved through one change request', async () => {
    const a = await post('admin', '/studio/apps/cw/changes', { title: 'Change the approval scenario Manager only' }, 201);
    await post('admin', `/studio/changes/${a.id}/workflows`, { code: 'manager-only', name: 'Manager only', spec: spec('Direct manager') }, 201);
    await post('admin', `/studio/changes/${a.id}/submit`, {}, 200);
    await post('publisher', `/studio/changes/${a.id}/publish`, {}, 200);

    let s = (await get('designer', '/studio/scenarios')).find((x: { code: string }) => x.code === 'manager-only');
    expect(s.shared).toBe(true);
    expect(s.published.versionNo).toBe(2);
    expect(s.usedBy.map((x: { code: string; versionNo: number; latest: boolean }) => [x.code, x.versionNo, x.latest])).toEqual([['chairs', 1, false], ['desks', 1, false]]);

    const r = await post('designer', '/studio/apps/cw/scenarios/manager-only/update-services', {}, 200);
    expect(r.skipped).toEqual([]);
    expect(r.change.items.map((i: { code: string }) => i.code).sort()).toEqual(['chairs', 'desks']);
    expect(r.change.items.every((i: { content: { approvalDefinitionVersionId: string } }) => i.content.approvalDefinitionVersionId === s.published.versionId)).toBe(true);
    // Nothing moves until the change is reviewed and published.
    s = (await get('designer', '/studio/scenarios')).find((x: { code: string }) => x.code === 'manager-only');
    expect(s.usedBy.every((x: { latest: boolean }) => !x.latest)).toBe(true);
    await post('designer', `/studio/changes/${r.change.id}/submit`, {}, 200);
    await post('publisher', `/studio/changes/${r.change.id}/publish`, {}, 200);
    s = (await get('designer', '/studio/scenarios')).find((x: { code: string }) => x.code === 'manager-only');
    expect(s.usedBy.every((x: { latest: boolean }) => x.latest)).toBe(true);
    const again = await post('designer', '/studio/apps/cw/scenarios/manager-only/update-services', {}, 422);
    expect(again.code).toBe('scenario_up_to_date');
    expect(serviceCode).toBe('chairs');
  });
});
