import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { CatalogService } from '../../src/platform/catalog/catalog.service';
import { FieldTypeRegistry } from '../../src/platform/renderer/field-types';
import { RendererService } from '../../src/platform/renderer/renderer.service';
import { SearchService } from '../../src/platform/search/search.service';
import { BaseTaskService } from '../../src/platform/task/base-task.service';
import { Customer360Aggregator } from '../../src/platform/task/customer-360';
import { TaskTypeRegistry } from '../../src/platform/task/task-type-registry';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { DummyTypeHandler } from '../support/dummy-type';
import { addToGroup, addUsers, asUser, closeDatabase, lastEvents } from '../support/engine';

describe('catalog, BaseTask and search (contract: test_dummy class)', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  const renderer = new RendererService(new FieldTypeRegistry());
  const approvals = new ApprovalService();
  const catalog = new CatalogService(renderer, approvals);
  const types = new TaskTypeRegistry();
  types.register(new DummyTypeHandler());
  const tasks = new BaseTaskService(types, catalog, renderer, approvals);
  const search = new SearchService(catalog);
  const admin = { roles: ['platform.catalog_admin'] };

  const form = {
    fields: [
      { key: 'item', type: 'text', label: { en: 'Item', ar: 'الصنف' }, required: true, maxLength: 200 },
      { key: 'amount', type: 'number', label: { en: 'Amount' }, required: true, min: 0 },
      { key: 'reason', type: 'textarea', label: { en: 'Reason' }, requiredWhen: 'amount > 1000' },
    ],
  };

  /** bob authors, admin2 publishes (maker-checker). Returns the published service version id. */
  async function publishService(code: string, opts: { approval?: string; audience?: unknown[]; name?: string; nameAr?: string } = {}): Promise<string> {
    const f = await asUser(t, t.bob, () => catalog.createFormVersion({ code: `${code}-form`, name: 'Form', schema: form }), admin);
    await asUser(t, u.admin2!, () => catalog.publishFormVersion(f.versionId), admin);
    const s = await asUser(
      t,
      t.bob,
      () =>
        catalog.createServiceVersion({
          code, sysClassName: 'test_dummy', name: opts.name ?? `Service ${code}`, nameAr: opts.nameAr, category: 'Testing',
          formVersionId: f.versionId, approvalDefinitionVersionId: opts.approval, defaultPriority: 3,
        }),
      admin,
    );
    await asUser(t, u.admin2!, () => catalog.publishServiceVersion(s.versionId), admin);
    await asUser(t, t.bob, () => catalog.setAudience(code, opts.audience ?? [{ kind: 'everyone' }]), admin);
    return s.versionId;
  }

  const create = (code: string, body: Record<string, unknown>, userId = t.alice) => asUser(t, userId, () => tasks.createRequest(code, body));

  beforeAll(async () => {
    t = await createTenant('cat');
    u = await addUsers(t, ['admin2', 'approver']);
    const a = await asUser(t, t.bob, () => approvals.createDefinitionVersion('cat-flow', 'Flow', { stages: [{ key: 'one', name: 'One', approvers: [{ type: 'user', userId: u.approver }] }] }), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(a.versionId), admin);
    await publishService('laptop', { approval: a.versionId, name: 'Laptop request', nameAr: 'طلب حاسوب محمول' });
    await publishService('plain');
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  describe('catalog', () => {
    it('requires the catalog admin role and enforces maker-checker on publish', async () => {
      await expect(asUser(t, t.bob, () => catalog.createFormVersion({ code: 'x-form', name: 'X', schema: form }))).rejects.toMatchObject({ response: { code: 'catalog_admin_required' } });
      const f = await asUser(t, t.bob, () => catalog.createFormVersion({ code: 'mc-form', name: 'MC', schema: form }), admin);
      expect(f.versionNo).toBe(1);
      await expect(asUser(t, t.bob, () => catalog.publishFormVersion(f.versionId), admin)).rejects.toMatchObject({ response: { code: 'maker_checker' } });
    });

    it('rejects invalid forms and services whose form or approval flow is unpublished', async () => {
      await expect(asUser(t, t.bob, () => catalog.createFormVersion({ code: 'bad-form', name: 'Bad', schema: { fields: [{ key: 'a', type: 'nope', label: { en: 'A' } }] } }), admin)).rejects.toMatchObject({ response: { code: 'form_invalid' } });
      const f = await asUser(t, t.bob, () => catalog.createFormVersion({ code: 'draft-form', name: 'Draft', schema: form }), admin);
      const s = await asUser(t, t.bob, () => catalog.createServiceVersion({ code: 'early', sysClassName: 'test_dummy', name: 'Early', category: 'T', formVersionId: f.versionId }), admin);
      await expect(asUser(t, u.admin2!, () => catalog.publishServiceVersion(s.versionId), admin)).rejects.toMatchObject({ response: { code: 'form_not_published' } });
    });

    it('shows each user only the services of their audience, latest published version only', async () => {
      await publishService('grp-only', { audience: [{ kind: 'group', groupId: t.groupFinance }] });
      await publishService('role-only', { audience: [{ kind: 'role', role: 'hr.staff' }] });
      await publishService('co-b', { audience: [{ kind: 'company', companyId: t.companyB }] });
      await addToGroup(t, t.groupFinance, [t.alice]);
      const codes = async (userId: string, over = {}) => (await asUser(t, userId, () => catalog.listVisible('en'), over)).map((s) => s.code);
      expect(await codes(t.alice, { groupIds: [t.groupFinance] })).toEqual(expect.arrayContaining(['grp-only', 'laptop', 'plain', 'co-b']));
      expect(await codes(t.alice, { groupIds: [t.groupFinance] })).not.toContain('role-only');
      expect(await codes(t.carol, { roles: ['hr.staff'] })).toEqual(expect.arrayContaining(['role-only', 'co-b']));
      expect(await codes(t.carol)).not.toContain('grp-only');
      // A new version replaces the old one in the listing.
      await publishService('plain');
      const plain = (await asUser(t, t.alice, () => catalog.listVisible('en'))).filter((s) => s.code === 'plain');
      expect(plain).toHaveLength(1);
      expect(plain[0]!.versionNo).toBe(2);
      await asUser(t, t.bob, () => catalog.setActive('co-b', false), admin);
      expect(await codes(t.carol)).not.toContain('co-b');
    });

    it('serves Arabic names and the form resolved for display', async () => {
      const ar = await asUser(t, t.alice, () => catalog.getVisible('laptop', 'ar'));
      expect(ar.name).toBe('طلب حاسوب محمول');
      expect(ar.fields.map((f) => [f.key, f.required])).toEqual([['item', true], ['amount', true], ['reason', false]]);
      await expect(asUser(t, t.carol, () => catalog.getVisible('grp-only', 'en'))).rejects.toMatchObject({ response: { code: 'not_found' } });
    });
  });

  describe('BaseTask', () => {
    it('creates a numbered request, stores the frozen versions and starts the approval', async () => {
      const r = await create('laptop', { formData: { item: 'ThinkPad', amount: 1500, reason: 'old one broke' }, companyId: t.companyA });
      expect(r).toMatchObject({ sysClassName: 'test_dummy', state: 'open', priority: 3, shortDescription: 'Laptop request', companyId: expect.any(String) });
      expect(r.number).toMatch(/^TST\d+$/);
      expect(r.request).toMatchObject({ formData: { item: 'ThinkPad', amount: 1500, reason: 'old one broke' } });
      expect((await lastEvents(r.id, 'approval.')).map((e) => e.event_type)).toEqual(['approval.started.v1', 'approval.step_opened.v1']);
    });

    it('returns field errors and creates nothing when the form is invalid', async () => {
      const before = await pool('app_migrator').query(`SELECT count(*)::int AS n FROM app.task WHERE tenant_id = $1`, [t.tenantId]);
      await expect(create('laptop', { formData: { item: 'X', amount: 5000 } })).rejects.toMatchObject({
        response: { code: 'form_data_invalid', details: [{ field: 'reason', code: 'required' }] },
      });
      const after = await pool('app_migrator').query(`SELECT count(*)::int AS n FROM app.task WHERE tenant_id = $1`, [t.tenantId]);
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it('refuses services the user cannot see, companies outside their scope, and types without a handler', async () => {
      await expect(create('grp-only', { formData: {} }, t.carol)).rejects.toMatchObject({ response: { code: 'not_found' } });
      await expect(create('plain', { formData: { item: 'a', amount: 1 } }, t.carol)).resolves.toMatchObject({ companyId: t.companyB });
      await expect(create('plain', { formData: { item: 'a', amount: 1 }, companyId: t.companyA }, t.carol)).rejects.toMatchObject({ response: { code: 'company_not_allowed' } });
      await expect(create('plain', { formData: { item: 'a', amount: 1 } })).rejects.toMatchObject({ response: { code: 'company_required' } });
      const bare = new BaseTaskService(new TaskTypeRegistry(), catalog, renderer, approvals);
      await expect(asUser(t, t.alice, () => bare.createRequest('plain', { formData: { item: 'a', amount: 1 }, companyId: t.companyA }))).rejects.toMatchObject({ response: { code: 'task_type_unavailable' } });
    });

    it('saves incomplete drafts without a number, then submits them', async () => {
      const d = await create('laptop', { formData: { item: 'Mac' }, submit: false, companyId: t.companyA });
      expect(d).toMatchObject({ state: 'draft', number: null });
      await expect(asUser(t, t.alice, () => tasks.submitDraft(d.id))).rejects.toMatchObject({ response: { code: 'form_data_invalid' } });
      await asUser(t, t.alice, () => tasks.updateDraft(d.id, { item: 'Mac', amount: 900 }));
      await expect(asUser(t, t.bob, () => tasks.submitDraft(d.id))).rejects.toThrow();
      const s = await asUser(t, t.alice, () => tasks.submitDraft(d.id));
      expect(s.state).toBe('open');
      expect(s.number).toMatch(/^TST\d+$/);
      expect(s.request!.formData).toEqual({ item: 'Mac', amount: 900 });
      await expect(asUser(t, t.alice, () => tasks.submitDraft(d.id))).rejects.toMatchObject({ response: { code: 'task_not_draft' } });
    });

    it('blocks submitting a draft whose service version has been replaced', async () => {
      const d = await create('plain', { formData: {}, submit: false, companyId: t.companyA });
      await publishService('plain');
      await expect(asUser(t, t.alice, () => tasks.submitDraft(d.id, { item: 'a', amount: 1 }))).rejects.toMatchObject({ response: { code: 'service_version_retired' } });
    });

    it('cancels a request together with its running approval', async () => {
      const r = await create('laptop', { formData: { item: 'Dock', amount: 50 }, companyId: t.companyA });
      await expect(asUser(t, t.bob, () => tasks.cancel(r.id))).rejects.toThrow();
      const c = await asUser(t, t.alice, () => tasks.cancel(r.id));
      expect(c.state).toBe('cancelled');
      expect(c.closedAt).not.toBeNull();
      const approval = await asUser(t, t.alice, () => approvals.forTask(r.id));
      expect(approval!.instance.state).toBe('cancelled');
    });

    it('resolves children and ancestors within what the user can see', async () => {
      const root = await create('plain', { formData: { item: 'root', amount: 1 }, companyId: t.companyA });
      const m = pool('app_migrator');
      const child = async (parentId: string, companyId: string, desc: string) => {
        const c = await m.connect();
        try {
          await c.query('BEGIN');
          const { rows } = await c.query(
            `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, short_description, parent_id) VALUES ($1, $2, 'test_dummy', $3, 'open', $4, $5) RETURNING id`,
            [t.tenantId, companyId, t.alice, desc, parentId],
          );
          await c.query(`INSERT INTO app.test_dummy (tenant_id, id) VALUES ($1, $2)`, [t.tenantId, rows[0].id]);
          await c.query('COMMIT');
          return rows[0].id as string;
        } finally {
          c.release();
        }
      };
      const kids: string[] = [];
      for (let i = 0; i < 5; i++) kids.push(await child(root.id, t.companyA, `child ${i}`));
      const hidden = await child(root.id, t.companyB, 'other company');
      const grandchild = await child(kids[0]!, t.companyA, 'grandchild');

      const p1 = await asUser(t, t.alice, () => tasks.children(root.id, 3), { companyIds: [t.companyA] });
      const p2 = await asUser(t, t.alice, () => tasks.children(root.id, 3, p1.nextCursor!), { companyIds: [t.companyA] });
      expect([...p1.items, ...p2.items].map((x) => x.id)).toEqual(kids);
      expect(p2.nextCursor).toBeNull();
      expect(p2.items.map((x) => x.id)).not.toContain(hidden);
      const up = await asUser(t, t.alice, () => tasks.ancestors(grandchild));
      expect(up.map((x) => x.id)).toEqual([root.id, kids[0]]);
    });

    it('pages "My requests" without gaps or repeats, even within one millisecond', async () => {
      const m = pool('app_migrator');
      const { rows: [dave] } = await m.query(`INSERT INTO app.app_user (tenant_id, external_id, email, display_name) VALUES ($1, 'dave', 'dave@x.example', 'Dave') RETURNING id`, [t.tenantId]);
      const c = await m.connect();
      try {
        await c.query('BEGIN');
        // One transaction: every row has the same created_at (now()), so only the id breaks ties.
        const { rows } = await c.query(
          `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, short_description)
           SELECT $1, $2, 'test_dummy', $3, 'open', 'bulk ' || g FROM generate_series(1, 25) g RETURNING id`,
          [t.tenantId, t.companyA, dave.id],
        );
        for (const r of rows) await c.query(`INSERT INTO app.test_dummy (tenant_id, id) VALUES ($1, $2)`, [t.tenantId, r.id]);
        await c.query('COMMIT');
      } finally {
        c.release();
      }
      const seen: string[] = [];
      let after: string | undefined;
      do {
        const p = await asUser(t, dave.id, () => tasks.myRequests('open', 7, after));
        seen.push(...p.items.map((x) => x.id));
        after = p.nextCursor ?? undefined;
      } while (after);
      expect(seen).toHaveLength(25);
      expect(new Set(seen).size).toBe(25);
      expect((await asUser(t, dave.id, () => tasks.myRequests('draft'))).items).toEqual([]);
      await expect(asUser(t, dave.id, () => tasks.myRequests('open', 5, 'not-a-cursor'))).rejects.toMatchObject({ response: { code: 'cursor_invalid' } });
    });

    it('lists the class registry with handler status', async () => {
      const classes = await asUser(t, t.alice, () => tasks.classes());
      expect(classes.find((c) => c.sysClassName === 'test_dummy')).toMatchObject({ numberPrefix: 'TST', handlerInstalled: true });
      expect(classes.find((c) => c.sysClassName === 'test_other')).toMatchObject({ handlerInstalled: false });
    });
  });

  describe('global search', () => {
    it('finds requests by number prefix, English stems and normalised Arabic, within RLS', async () => {
      const en = await create('plain', { formData: { item: 'a', amount: 1 }, companyId: t.companyA, shortDescription: 'Printers jammed on floor three' });
      const ar = await create('plain', { formData: { item: 'a', amount: 1 }, companyId: t.companyA, shortDescription: 'طابعة مُعطّلة في الإدارة' });
      const ids = async (q: string, userId = t.alice) => (await asUser(t, userId, () => search.search(q, 'en'))).tasks.items.map((x) => x.id);
      expect(await ids('printer jam')).toContain(en.id);
      expect(await ids(en.number!)).toEqual([en.id]);
      expect(await ids(en.number!.slice(0, 6))).toContain(en.id); // prefix + 3 digits
      expect(await ids('معطلة')).toContain(ar.id); // query without diacritics finds text with them
      expect(await ids('printer jam', t.carol)).toEqual([]);
    });

    it('returns visible services by name in English and Arabic', async () => {
      const r = await asUser(t, t.alice, () => search.search('laptop', 'en'));
      expect(r.services.map((s) => s.code)).toContain('laptop');
      const a = await asUser(t, t.alice, () => search.search('حاسوب', 'ar'));
      expect(a.services[0]).toMatchObject({ code: 'laptop', name: 'طلب حاسوب محمول' });
      const hidden = await asUser(t, t.carol, () => search.search('Service grp-only', 'en'));
      expect(hidden.services.map((s) => s.code)).not.toContain('grp-only');
    });

    it('validates the query', async () => {
      await expect(asUser(t, t.alice, () => search.search('a', 'en'))).rejects.toMatchObject({ response: { code: 'query_too_short' } });
      await expect(asUser(t, t.alice, () => search.search('x'.repeat(201), 'en'))).rejects.toMatchObject({ response: { code: 'query_too_long' } });
    });
  });

  describe('Customer 360', () => {
    it('aggregates registered providers and isolates a failing one', async () => {
      const agg = new Customer360Aggregator();
      agg.register({
        source: 'dummy',
        supports: (k) => k === 'account',
        fetch: async (tx) => {
          const { rows } = await tx.query(`SELECT id, number, sys_class_name, short_description, state, created_at FROM app.task WHERE sys_class_name = 'test_dummy' ORDER BY created_at LIMIT 2`);
          return rows.map((r) => ({ taskId: r.id, number: r.number, sysClassName: r.sys_class_name, shortDescription: r.short_description, state: r.state, createdAt: r.created_at.toISOString() }));
        },
      });
      agg.register({ source: 'broken', supports: () => true, fetch: async (tx) => (await tx.query('SELECT * FROM app.no_such_table')).rows });
      agg.register({ source: 'other-kind', supports: (k) => k === 'contact', fetch: async () => [] });
      expect(() => agg.register({ source: 'dummy', supports: () => true, fetch: async () => [] })).toThrow('already registered');
      const sections = await asUser(t, t.alice, () => agg.aggregate({ kind: 'account', id: 'ACC-1' }));
      expect(sections.map((s) => [s.source, s.status])).toEqual([['broken', 'unavailable'], ['dummy', 'ok']]);
      expect(sections[1]!.items).toHaveLength(2);
    });
  });
});
