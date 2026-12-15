import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { CatalogService } from '../../src/platform/catalog/catalog.service';
import { DelegationService } from '../../src/platform/delegation/delegation.service';
import { ProfileService } from '../../src/platform/profile/profile.service';
import { FieldTypeRegistry } from '../../src/platform/renderer/field-types';
import { RendererService } from '../../src/platform/renderer/renderer.service';
import { currentTx } from '../../src/platform/shared/database/request-context';
import { BaseTaskService } from '../../src/platform/task/base-task.service';
import { TaskTypeRegistry } from '../../src/platform/task/task-type-registry';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { DummyTypeHandler } from '../support/dummy-type';
import { addToGroup, addUsers, asUser, closeDatabase } from '../support/engine';
import { adminUrlFor, TEST_DB_NAME } from '../support/env';

/** The Phase 2 API additions the portal relies on: profile, directory, counters, To-Do, archive, draft discard, task detail. */
describe('portal API', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  const renderer = new RendererService(new FieldTypeRegistry());
  const approvals = new ApprovalService();
  const catalog = new CatalogService(renderer, approvals);
  const types = new TaskTypeRegistry();
  types.register(new DummyTypeHandler());
  const tasks = new BaseTaskService(types, catalog, renderer, approvals);
  const profile = new ProfileService();
  const delegations = new DelegationService();
  const admin = { roles: ['platform.catalog_admin'] };
  const m = () => pool('app_migrator');

  const form = { fields: [{ key: 'item', type: 'text', label: { en: 'Item', ar: 'الصنف' }, required: true, maxLength: 200 }] };

  /**
   * Back-dates a closed request. created_at is set by the database and immutable for every
   * application role, so the fixture uses the cluster admin with triggers off for this one row.
   */
  async function backdateClosed(taskId: string, ageDays: number, closedDaysAgo: number): Promise<void> {
    const c = new pg.Client({ connectionString: adminUrlFor(TEST_DB_NAME) });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL session_replication_role = replica`);
      await c.query(
        `UPDATE app.task SET state = 'closed', created_at = now() - make_interval(days => $3), closed_at = now() - make_interval(days => $4)
          WHERE tenant_id = $1 AND id = $2`,
        [t.tenantId, taskId, ageDays, closedDaysAgo],
      );
      await c.query('COMMIT');
    } finally {
      await c.end();
    }
  }

  beforeAll(async () => {
    t = await createTenant('portal');
    u = await addUsers(t, ['admin2', 'approver', 'deputy', 'zainab']);
    await m().query(`UPDATE app.app_user SET display_name = 'Zainab Haddad' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, u.zainab]);
    const a = await asUser(t, t.bob, () => approvals.createDefinitionVersion('p-flow', 'Flow', { stages: [{ key: 'one', name: 'One', approvers: [{ type: 'user', userId: u.approver }] }] }), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(a.versionId), admin);
    const f = await asUser(t, t.bob, () => catalog.createFormVersion({ code: 'p-form', name: 'Form', schema: form }), admin);
    await asUser(t, u.admin2!, () => catalog.publishFormVersion(f.versionId), admin);
    const s = await asUser(
      t,
      t.bob,
      () =>
        catalog.createServiceVersion({
          code: 'p-svc', sysClassName: 'test_dummy', name: 'Portal service', nameAr: 'خدمة البوابة', category: 'Testing',
          formVersionId: f.versionId, approvalDefinitionVersionId: a.versionId,
        }),
      admin,
    );
    await asUser(t, u.admin2!, () => catalog.publishServiceVersion(s.versionId), admin);
    await asUser(t, t.bob, () => catalog.setAudience('p-svc', [{ kind: 'everyone' }]), admin);
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  describe('profile', () => {
    it('returns the signed-in user with companies, groups and roles', async () => {
      await addToGroup(t, t.groupOps, [t.alice]);
      const me = await asUser(t, t.alice, () => profile.me(), { groupIds: [t.groupOps], roles: ['b.role', 'a.role'] });
      expect(me).toMatchObject({ id: t.alice, locale: 'en', roles: ['a.role', 'b.role'] });
      expect(me.companies.map((c) => c.id).sort()).toEqual([t.companyA, t.companyB].sort());
      expect(me.groups.map((g) => g.id)).toEqual([t.groupOps]);
    });

    it('saves the language preference for the caller only and rejects unknown locales', async () => {
      const me = await asUser(t, t.alice, () => profile.setPreferences({ locale: 'ar' }));
      expect(me.locale).toBe('ar');
      const bob = await asUser(t, t.bob, () => profile.me());
      expect(bob.locale).toBe('en');
      await expect(asUser(t, t.alice, () => profile.setPreferences({ locale: 'fr' }))).rejects.toMatchObject({ response: { code: 'preferences_invalid' } });
      await expect(asUser(t, t.alice, () => profile.setPreferences({ locale: 'en', isAdmin: true }))).rejects.toMatchObject({ response: { code: 'preferences_invalid' } });
    });

    it('app_rw cannot update app_user directly; only the definer function changes the caller row', async () => {
      await expect(
        asUser(t, t.alice, async () => {
          await currentTx().query(`UPDATE app.app_user SET locale = 'ar' WHERE id = $1`, [t.bob]);
        }),
      ).rejects.toMatchObject({ code: '42501' });
    });

    it('finds active people by name or email, never system users, and escapes LIKE wildcards', async () => {
      const hits = await asUser(t, t.alice, () => profile.directory('zain'));
      expect(hits.map((h) => h.id)).toEqual([u.zainab]);
      expect(await asUser(t, t.alice, () => profile.directory('%%'))).toEqual([]);
      const sys = await asUser(t, t.alice, () => profile.directory('system'));
      expect(sys.map((h) => h.id)).not.toContain(t.system);
      await expect(asUser(t, t.alice, () => profile.directory('z'))).rejects.toMatchObject({ response: { code: 'query_too_short' } });
    });
  });

  it('names users by id for lists and timelines, within the tenant only', async () => {
    const other = await createTenant('portal-other');
    const named = await asUser(t, t.alice, () => profile.usersByIds([t.bob, u.zainab!, other.alice, t.bob]));
    expect(named.map((n) => n.id).sort()).toEqual([t.bob, u.zainab].sort());
    await expect(asUser(t, t.alice, () => profile.usersByIds(['nope']))).rejects.toMatchObject({ response: { code: 'ids_invalid' } });
  });

  describe('lists and counters', () => {
    it('counts drafts, open, completed, archived, To-Do and inbox per user', async () => {
      const draft = await asUser(t, t.carol, () => tasks.createRequest('p-svc', { formData: {}, submit: false }));
      const open = await asUser(t, t.carol, () => tasks.createRequest('p-svc', { formData: { item: 'A' } }));
      const done = await asUser(t, t.carol, () => tasks.createRequest('p-svc', { formData: { item: 'B' } }));
      await m().query(`UPDATE app.task SET state = 'closed', closed_at = now() WHERE tenant_id = $1 AND id = $2`, [t.tenantId, done.id]);
      const old = await asUser(t, t.carol, () => tasks.createRequest('p-svc', { formData: { item: 'C' } }));
      await backdateClosed(old.id, 200, 120);

      const c = await asUser(t, t.carol, () => tasks.counters());
      expect(c).toEqual({ draft: 1, open: 1, completed: 1, archived: 1, todo: 0, inbox: 0, unread: 0 });

      const ids = async (filter: 'draft' | 'open' | 'completed' | 'archived') => (await asUser(t, t.carol, () => tasks.myRequests(filter))).items.map((i) => i.id);
      expect(await ids('draft')).toEqual([draft.id]);
      expect(await ids('open')).toEqual([open.id]);
      expect(await ids('completed')).toEqual([done.id]);
      expect(await ids('archived')).toEqual([old.id]);

      // Every pending step of the approver is counted once, matching the inbox list.
      const approverCounts = await asUser(t, u.approver!, () => tasks.counters());
      expect(approverCounts.inbox).toBe((await asUser(t, u.approver!, () => approvals.inbox(200))).length);
    });

    it('counts inbox items of an active delegation for the delegate', async () => {
      const before = await asUser(t, u.approver!, () => approvals.inboxCount());
      expect(before).toBeGreaterThan(0);
      expect(await asUser(t, u.deputy!, () => approvals.inboxCount())).toBe(0);
      const now = Date.now();
      const d = await asUser(t, u.approver!, () => delegations.create({ delegateId: u.deputy!, validFrom: new Date(now - 60_000), validTo: new Date(now + 3_600_000) }));
      expect(await asUser(t, u.deputy!, () => approvals.inboxCount())).toBe(before);
      await asUser(t, u.approver!, () => delegations.revoke(d.id));
      expect(await asUser(t, u.deputy!, () => approvals.inboxCount())).toBe(0);
    });

    it('To-Do holds open work assigned to me or unpicked in my groups', async () => {
      const mine = await asUser(t, t.alice, () => tasks.createRequest('p-svc', { formData: { item: 'mine' }, companyId: t.companyA }));
      const grp = await asUser(t, t.alice, () => tasks.createRequest('p-svc', { formData: { item: 'group' }, companyId: t.companyA }));
      const taken = await asUser(t, t.alice, () => tasks.createRequest('p-svc', { formData: { item: 'taken' }, companyId: t.companyA }));
      await m().query(`UPDATE app.task SET assigned_to = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, mine.id, t.bob]);
      await m().query(`UPDATE app.task SET assignment_group_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, grp.id, t.groupFinance]);
      await m().query(`UPDATE app.task SET assignment_group_id = $3, assigned_to = $4 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, taken.id, t.groupFinance, t.alice]);
      await addToGroup(t, t.groupFinance, [t.bob]);
      const todo = await asUser(t, t.bob, () => tasks.todo(), { groupIds: [t.groupFinance] });
      expect(todo.items.map((i) => i.id).sort()).toEqual([mine.id, grp.id].sort());
      expect((await asUser(t, t.bob, () => tasks.counters(), { groupIds: [t.groupFinance] })).todo).toBe(2);
      // Without the group in the session, only the direct assignment is visible.
      expect((await asUser(t, t.bob, () => tasks.todo())).items.map((i) => i.id)).toEqual([mine.id]);
    });

    it('pages To-Do with the keyset cursor', async () => {
      const p1 = await asUser(t, t.bob, () => tasks.todo(1), { groupIds: [t.groupFinance] });
      expect(p1.items).toHaveLength(1);
      expect(p1.nextCursor).not.toBeNull();
      const p2 = await asUser(t, t.bob, () => tasks.todo(1, p1.nextCursor!), { groupIds: [t.groupFinance] });
      expect(p2.items).toHaveLength(1);
      expect(p2.items[0]!.id).not.toBe(p1.items[0]!.id);
      expect(p2.nextCursor).toBeNull();
    });
  });

  describe('drafts and task detail', () => {
    it('discards only my own drafts, as a soft delete', async () => {
      const d = await asUser(t, t.alice, () => tasks.createRequest('p-svc', { formData: { item: 'x' }, submit: false, companyId: t.companyA }));
      await expect(asUser(t, t.bob, () => tasks.discardDraft(d.id))).rejects.toMatchObject({ response: { code: 'not_found' } });
      await asUser(t, t.alice, () => tasks.discardDraft(d.id));
      await expect(asUser(t, t.alice, () => tasks.get(d.id))).rejects.toMatchObject({ response: { code: 'not_found' } });
      const row = await m().query(`SELECT deleted_at, deleted_by FROM app.task WHERE tenant_id = $1 AND id = $2`, [t.tenantId, d.id]);
      expect(row.rows[0]).toMatchObject({ deleted_at: expect.any(Date), deleted_by: t.alice });
      const submitted = await asUser(t, t.alice, () => tasks.createRequest('p-svc', { formData: { item: 'y' }, companyId: t.companyA }));
      await expect(asUser(t, t.alice, () => tasks.discardDraft(submitted.id))).rejects.toMatchObject({ response: { code: 'task_not_draft' } });
    });

    it('task detail carries the service (localized) and the frozen form', async () => {
      const r = await asUser(t, t.alice, () => tasks.createRequest('p-svc', { formData: { item: 'detail' }, companyId: t.companyA }));
      const en = await asUser(t, t.alice, () => tasks.get(r.id, 'en'));
      expect(en.service).toEqual({ code: 'p-svc', name: 'Portal service', versionNo: 1, status: 'published' });
      expect(en.form?.fields.map((f) => f.key)).toEqual(['item']);
      const ar = await asUser(t, t.alice, () => tasks.get(r.id, 'ar'));
      expect(ar.service?.name).toBe('خدمة البوابة');
    });
  });
});
