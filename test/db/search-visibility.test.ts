import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { DelegationService } from '../../src/platform/delegation/delegation.service';
import { closePools, createTenant, inTx, insertTask, pool, type Ctx, type TenantFixture } from '../support/db';
import { addUsers, asUser, closeDatabase } from '../support/engine';

/**
 * app.search_task_ids is SECURITY DEFINER and applies the task visibility rules
 * itself (see 0107_search.sql for why). This test pins it to RLS: for every kind
 * of user, it must return exactly the matching tasks that app.task lets them read.
 */
describe('search visibility equals task RLS', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  const word = 'zebracorn';

  async function task(over: { companyId: string; openedBy: string; assignedTo?: string; group?: string; deleted?: boolean }) {
    const c = await pool('app_migrator').connect();
    try {
      await c.query('BEGIN');
      const r = await insertTask(c, t.tenantId, {
        companyId: over.companyId, openedBy: over.openedBy, assignedTo: over.assignedTo, assignmentGroupId: over.group,
        shortDescription: `${word} ${Math.random().toString(36).slice(2, 8)}`,
      });
      if (over.deleted) await c.query(`UPDATE app.task SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [r.id, over.openedBy]);
      await c.query('COMMIT');
      return r.id;
    } finally {
      c.release();
    }
  }

  beforeAll(async () => {
    t = await createTenant('srchvis');
    u = await addUsers(t, ['approver', 'delegate', 'agent', 'admin2']);
    await task({ companyId: t.companyA, openedBy: t.alice });
    await task({ companyId: t.companyB, openedBy: t.carol });
    await task({ companyId: t.companyA, openedBy: t.carol, assignedTo: t.bob });
    await task({ companyId: t.companyA, openedBy: t.carol, group: t.groupOps });
    await task({ companyId: t.companyB, openedBy: t.alice, group: t.groupFinance });
    await task({ companyId: t.companyA, openedBy: t.alice, deleted: true });
    const approved = await task({ companyId: t.companyA, openedBy: t.carol });
    for (let i = 0; i < 3; i++) await task({ companyId: t.companyA, openedBy: u.agent! });

    const approvals = new ApprovalService();
    const admin = { roles: ['platform.catalog_admin'] };
    const d = await asUser(t, t.bob, () => approvals.createDefinitionVersion('vis', 'Vis', { stages: [{ key: 's', name: 'S', approvers: [{ type: 'user', userId: u.approver }] }] }), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(d.versionId), admin);
    await asUser(t, t.carol, () => approvals.start({ taskId: approved, definitionVersionId: d.versionId, requesterId: t.carol, context: {} }), { companyIds: [t.companyA, t.companyB] });
    const now = Date.now();
    await asUser(t, u.approver!, () => new DelegationService().create({ delegateId: u.delegate!, validFrom: new Date(now - 60_000), validTo: new Date(now + 3_600_000) }));
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  const both = (ctx: Ctx) =>
    inTx(pool('app_rw'), ctx, async (c) => {
      const viaSearch = await c.query(`SELECT task_id FROM app.search_task_ids($1, false, NULL, NULL, 101)`, [word]);
      const viaRls = await c.query(`SELECT id FROM app.task WHERE deleted_at IS NULL AND short_description LIKE $1`, [`${word}%`]);
      return { search: viaSearch.rows.map((r) => r.task_id).sort(), rls: viaRls.rows.map((r) => r.id).sort() };
    });

  const cases: [string, () => Ctx][] = [
    ['requester in both companies', () => ({ tenantId: t.tenantId, userId: t.alice, companyIds: [t.companyA, t.companyB] })],
    ['requester in one company', () => ({ tenantId: t.tenantId, userId: t.alice, companyIds: [t.companyA] })],
    ['assignee', () => ({ tenantId: t.tenantId, userId: t.bob, companyIds: [t.companyA, t.companyB] })],
    ['group member', () => ({ tenantId: t.tenantId, userId: u.agent!, companyIds: [t.companyA, t.companyB], groupIds: [t.groupOps, t.groupFinance] })],
    ['approver', () => ({ tenantId: t.tenantId, userId: u.approver!, companyIds: [t.companyA] })],
    ['delegate of the approver', () => ({ tenantId: t.tenantId, userId: u.delegate!, companyIds: [t.companyA] })],
    ['agent with task.read_all', () => ({ tenantId: t.tenantId, userId: u.agent!, companyIds: [t.companyA, t.companyB], roles: ['task.read_all'] })],
    ['task.read_all limited to company B', () => ({ tenantId: t.tenantId, userId: u.agent!, companyIds: [t.companyB], roles: ['task.read_all'] })],
    ['user with no access', () => ({ tenantId: t.tenantId, userId: u.admin2!, companyIds: [t.companyA, t.companyB] })],
  ];

  for (const [name, ctx] of cases) {
    it(`matches RLS for: ${name}`, async () => {
      const r = await both(ctx());
      expect(r.search).toEqual(r.rls);
    });
  }

  it('the cases are not trivially empty', async () => {
    const sizes = await Promise.all(cases.map(async ([, ctx]) => (await both(ctx())).rls.length));
    expect(sizes.filter((n) => n > 0).length).toBeGreaterThanOrEqual(7);
    expect(Math.max(...sizes)).toBeGreaterThanOrEqual(9);
  });

  it('returns nothing outside a request context or for another tenant', async () => {
    const none = await inTx(pool('app_rw'), null, (c) => c.query(`SELECT * FROM app.search_task_ids($1, false, NULL, NULL, 10)`, [word]));
    expect(none.rows).toEqual([]);
    const other = await createTenant('srchvis2');
    const r = await both({ tenantId: other.tenantId, userId: other.alice, companyIds: [other.companyA], roles: ['task.read_all'] });
    expect(r.search).toEqual([]);
  });

  it('pages without gaps or repeats', async () => {
    const ctx = { tenantId: t.tenantId, userId: u.agent!, companyIds: [t.companyA, t.companyB], roles: ['task.read_all'] };
    const seen: string[] = [];
    let after: { at: string; id: string } | null = null;
    for (;;) {
      const page: { task_id: string; at: string }[] = await inTx(pool('app_rw'), ctx, async (c) =>
        (await c.query(`SELECT task_id, created_at::text AS at FROM app.search_task_ids($1, false, $2, $3, 3)`, [word, after?.at ?? null, after?.id ?? null])).rows,
      );
      seen.push(...page.map((p) => p.task_id));
      if (page.length < 3) break;
      after = { at: page[2]!.at, id: page[2]!.task_id };
    }
    const all = (await both(ctx)).rls;
    expect(seen.sort()).toEqual(all);
  });
});
