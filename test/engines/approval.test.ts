import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { currentTx } from '../../src/platform/shared/database/request-context';
import { DelegationService } from '../../src/platform/delegation/delegation.service';
import { closePools, createTenant, inTx, insertTask, pool, type TenantFixture, userCtx } from '../support/db';
import { addToGroup, addUsers, asUser, asWorker, closeDatabase, lastEvents } from '../support/engine';

const approvals = new ApprovalService();
const delegations = new DelegationService();

describe('approval engine (contract: test_dummy class)', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  let v1: string;
  let admin2: string;

  const spec = (overrides: Record<string, unknown> = {}) => ({
    stages: [
      { key: 'manager', name: 'Line manager', approvers: [{ type: 'manager_of_requester' }], slaMinutes: 60,
        escalation: { approvers: [{ type: 'user', userId: u.director }] } },
      { key: 'finance', name: 'Finance', approvers: [{ type: 'group', groupId: t.groupFinance }], condition: 'amount > 5000', rule: 'any' },
      { key: 'ops', name: 'Operations', approvers: [{ type: 'group', groupId: t.groupOps }], onReturn: 'resume' },
    ],
    ...overrides,
  });

  const newTask = (openedBy = t.alice) =>
    inTx(pool('app_rw'), userCtx(t, openedBy, { companyIds: [t.companyA, t.companyB] }), (c) =>
      insertTask(c, t.tenantId, { companyId: t.companyA, openedBy }),
    ).then((r) => r.id);

  async function publish(s: unknown, code = 'purchase'): Promise<string> {
    const draft = await asUser(t, t.bob, () => approvals.createDefinitionVersion(code, 'Purchase', s), { roles: ['platform.catalog_admin'] });
    await asUser(t, admin2, () => approvals.publishDefinitionVersion(draft.versionId), { roles: ['platform.catalog_admin'] });
    return draft.versionId;
  }

  const start = (taskId: string, amount: number, definitionVersionId = v1, requesterId = t.alice) =>
    asUser(t, requesterId, () => approvals.start({ taskId, definitionVersionId, requesterId, context: { amount } }));

  const decide = (userId: string, taskId: string, stepId: string, decision: 'approve' | 'reject' | 'return' | 'comment' | 'reassign', extra = {}) =>
    asUser(t, userId, () => approvals.decide({ taskId, stepId, decision, ...extra }));

  beforeAll(async () => {
    t = await createTenant('appr');
    u = await addUsers(t, ['manager', 'fin1', 'fin2', 'ops1', 'director', 'deputy', 'admin2']);
    admin2 = u.admin2!;
    await pool('app_migrator').query(`UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.alice, u.manager]);
    await addToGroup(t, t.groupFinance, [u.fin1!, u.fin2!, t.alice]);
    await addToGroup(t, t.groupOps, [u.ops1!]);
    v1 = await publish(spec());
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('enforces maker-checker on definitions', async () => {
    const draft = await asUser(t, t.bob, () => approvals.createDefinitionVersion('mc', 'MC', spec()), { roles: ['platform.catalog_admin'] });
    await expect(
      asUser(t, t.bob, () => approvals.publishDefinitionVersion(draft.versionId), { roles: ['platform.catalog_admin'] }),
    ).rejects.toMatchObject({ response: { code: 'maker_checker' } });
  });

  it('rejects invalid definitions (bad condition, duplicate keys, all-conditional)', async () => {
    const bad = {
      stages: [
        { key: 'a', name: 'A', approvers: [{ type: 'user', userId: u.fin1 }], condition: 'amount >' },
        { key: 'a', name: 'B', approvers: [{ type: 'user', userId: u.fin1 }], condition: 'x == 1' },
      ],
    };
    await expect(
      asUser(t, t.bob, () => approvals.createDefinitionVersion('bad', 'Bad', bad), { roles: ['platform.catalog_admin'] }),
    ).rejects.toMatchObject({ response: { code: 'approval_spec_invalid' } });
  });

  it('runs a multi-stage approval, skipping stages whose condition is false', async () => {
    const taskId = await newTask();
    const { stepId } = await start(taskId, 100);
    const r1 = await decide(u.manager!, taskId, stepId, 'approve');
    expect(r1.instanceState).toBe('running');
    const r2 = await decide(u.ops1!, taskId, r1.nextStepId!, 'approve');
    expect(r2.instanceState).toBe('approved');
    const types = (await lastEvents(taskId, 'approval.')).map((e) => e.event_type);
    expect(types).toEqual([
      'approval.started.v1', 'approval.step_opened.v1', 'approval.step_closed.v1',
      'approval.step_opened.v1', 'approval.step_closed.v1', 'approval.completed.v1',
    ]);
    const started = (await lastEvents(taskId, 'approval.started')).at(0)!;
    expect(started.payload.skipped).toEqual(['finance']);
  });

  it('includes the finance stage when amount > 5000 and excludes the requester from its approvers', async () => {
    const taskId = await newTask();
    const { stepId } = await start(taskId, 9000);
    const r1 = await decide(u.manager!, taskId, stepId, 'approve');
    const view = await asUser(t, u.fin1!, () => approvals.forTask(taskId));
    const financeStep = view!.steps.find((s) => s.stage_key === 'finance')!;
    expect(financeStep.id).toBe(r1.nextStepId);
    expect(financeStep.approvers.map((a) => a.user_id).sort()).toEqual([u.fin1, u.fin2].sort());
  });

  it('ends on reject and requires a comment to reject', async () => {
    const taskId = await newTask();
    const { stepId } = await start(taskId, 100);
    await expect(decide(u.manager!, taskId, stepId, 'reject')).rejects.toMatchObject({ response: { code: 'comment_required' } });
    const r = await decide(u.manager!, taskId, stepId, 'reject', { comment: 'Budget frozen' });
    expect(r.instanceState).toBe('rejected');
    await expect(decide(u.ops1!, taskId, stepId, 'approve')).rejects.toMatchObject({ response: { code: 'approval_not_running' } });
  });

  it('returns to requester and restarts from stage 1 on resubmit (onReturn = restart)', async () => {
    const taskId = await newTask();
    const { stepId } = await start(taskId, 100);
    await decide(u.manager!, taskId, stepId, 'return', { comment: 'Attach the quote' });
    // Home page: the request waits for its requester, and the decision counts for the approver today.
    expect(await asUser(t, t.alice, () => approvals.returnedToMe())).toContain(taskId);
    expect(await asUser(t, t.bob, () => approvals.returnedToMe())).not.toContain(taskId);
    const mine = await asUser(t, u.manager!, () => approvals.myDecisions('Asia/Dubai'));
    expect(mine.days).toHaveLength(7);
    expect(mine.days.at(-1)!.count).toBeGreaterThanOrEqual(1);
    expect(mine.month.decided).toBeGreaterThanOrEqual(mine.days.at(-1)!.count);
    const ev = (await lastEvents(taskId, 'approval.returned')).at(0)!;
    expect(ev.payload).toMatchObject({ pause_sla: true, on_return: 'restart' });
    await expect(asUser(t, t.bob, () => approvals.resubmit(taskId))).rejects.toMatchObject({ response: { code: 'not_requester' } });
    const { stepId: again } = await asUser(t, t.alice, () => approvals.resubmit(taskId));
    const view = await asUser(t, t.alice, () => approvals.forTask(taskId));
    expect(view!.steps.find((s) => s.id === again)).toMatchObject({ stage_key: 'manager', round: 2 });
    expect(await asUser(t, t.alice, () => approvals.returnedToMe())).not.toContain(taskId);
  });

  it('resumes at the returning stage when the definition says so (onReturn = resume)', async () => {
    const taskId = await newTask();
    const { stepId } = await start(taskId, 100);
    const r1 = await decide(u.manager!, taskId, stepId, 'approve');
    await decide(u.ops1!, taskId, r1.nextStepId!, 'return', { comment: 'Clarify dates' });
    const { stepId: again } = await asUser(t, t.alice, () => approvals.resubmit(taskId));
    const view = await asUser(t, t.alice, () => approvals.forTask(taskId));
    expect(view!.steps.find((s) => s.id === again)).toMatchObject({ stage_key: 'ops', round: 2 });
  });

  it('separation of duties: the requester can never decide, even if added by hand', async () => {
    const taskId = await newTask(t.bob);
    await pool('app_migrator').query(`UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.bob, u.manager]);
    const { stepId } = await start(taskId, 100, v1, t.bob);
    await expect(decide(t.bob, taskId, stepId, 'approve')).rejects.toMatchObject({ response: { code: 'not_an_approver' } });
    // Bypass the service: the database refuses the requester as approver and as decider.
    await expect(
      pool('app_migrator').query(
        `INSERT INTO app.approval_step_approver (tenant_id, step_id, user_id, task_id) VALUES ($1, $2, $3, $4)`,
        [t.tenantId, stepId, t.bob, taskId],
      ),
    ).rejects.toMatchObject({ constraint: 'approval_separation_of_duties' });
  });

  it("separation of duties: the requester's delegate cannot approve the requester's request", async () => {
    // alice delegates to the manager, who is also alice's approver.
    const now = Date.now();
    await asUser(t, t.alice, () =>
      delegations.create({ delegateId: u.manager!, validFrom: new Date(now - 60_000), validTo: new Date(now + 3_600_000) }),
    );
    const taskId = await newTask();
    const { stepId } = await start(taskId, 100);
    await expect(decide(u.manager!, taskId, stepId, 'approve')).rejects.toMatchObject({ constraint: 'approval_separation_of_duties' });
    const mine = await asUser(t, t.alice, () => delegations.mine());
    for (const d of mine.filter((x) => !x.revokedAt && x.delegatorId === t.alice)) await asUser(t, t.alice, () => delegations.revoke(d.id));
  });

  it('lets a delegate act for an absent approver only inside the delegation window', async () => {
    const taskId = await newTask();
    const { stepId } = await start(taskId, 100);
    // Not yet delegated: deputy cannot act.
    await expect(decide(u.deputy!, taskId, stepId, 'approve')).rejects.toMatchObject({ response: { code: 'not_an_approver' } });
    const now = Date.now();
    const d = await asUser(t, u.manager!, () =>
      delegations.create({ delegateId: u.deputy!, validFrom: new Date(now - 1000), validTo: new Date(now + 3_600_000), reason: 'Leave' }),
    );
    // The deputy sees the item in their inbox, marked as on behalf of the manager.
    const inbox = await asUser(t, u.deputy!, () => approvals.inbox());
    expect(inbox.find((i) => i.stepId === stepId)).toMatchObject({ onBehalfOf: u.manager });
    const r = await decide(u.deputy!, taskId, stepId, 'approve', { comment: 'On behalf of manager' });
    expect(r.instanceState).toBe('running');
    const view = await asUser(t, t.alice, () => approvals.forTask(taskId));
    expect(view!.decisions.at(-1)).toMatchObject({ actor_id: u.deputy, on_behalf_of: u.manager, decision: 'approve' });
    // Overlapping delegation from the same person is rejected.
    await expect(
      asUser(t, u.manager!, () => delegations.create({ delegateId: u.fin1!, validFrom: new Date(now), validTo: new Date(now + 1000) })),
    ).rejects.toMatchObject({ response: { code: 'delegation_overlap' } });
    await asUser(t, u.manager!, () => delegations.revoke(d.id));
  });

  it('requires every approver under rule "all"', async () => {
    const vAll = await publish({ stages: [{ key: 'board', name: 'Board', approvers: [{ type: 'group', groupId: t.groupFinance }], rule: 'all' }] }, 'board');
    const taskId = await newTask(t.bob);
    const { stepId } = await start(taskId, 1, vAll, t.bob);
    const order = [u.fin1!, u.fin2!, t.alice];
    expect((await decide(order[0]!, taskId, stepId, 'approve')).instanceState).toBe('running');
    expect((await decide(order[1]!, taskId, stepId, 'approve')).instanceState).toBe('running');
    expect((await decide(order[2]!, taskId, stepId, 'approve')).instanceState).toBe('approved');
  });

  it('reassigns a step to another user', async () => {
    const taskId = await newTask();
    const { stepId } = await start(taskId, 100);
    await decide(u.manager!, taskId, stepId, 'reassign', { reassignTo: u.director });
    await expect(decide(u.manager!, taskId, stepId, 'approve')).rejects.toMatchObject({ response: { code: 'not_an_approver' } });
    expect((await decide(u.director!, taskId, stepId, 'approve')).instanceState).toBe('running');
    await expect(decide(u.ops1!, taskId, stepId, 'reassign', { reassignTo: t.alice })).rejects.toBeTruthy();
  });

  it('escalates an open step to the stage escalation approvers (absent approver)', async () => {
    const taskId = await newTask();
    const { stepId } = await start(taskId, 100);
    expect(await asWorker(t, () => approvals.escalateStep(stepId))).toBe(true);
    const inbox = await asUser(t, u.director!, () => approvals.inbox());
    expect(inbox.some((i) => i.stepId === stepId)).toBe(true);
    expect((await decide(u.director!, taskId, stepId, 'approve')).instanceState).toBe('running');
    expect(await asWorker(t, () => approvals.escalateStep(stepId))).toBe(false); // step closed
  });

  it('keeps running requests on their version when a new version is published (mid-flight change)', async () => {
    const running = await newTask();
    const { stepId } = await start(running, 100);
    const v2 = await publish(
      { stages: [{ key: 'only', name: 'Only', approvers: [{ type: 'user', userId: u.director }] }] },
      'purchase',
    );
    // Old request still follows v1: manager approves, ops is next.
    const r = await decide(u.manager!, running, stepId, 'approve');
    const view = await asUser(t, t.alice, () => approvals.forTask(running));
    expect(view!.steps.find((s) => s.id === r.nextStepId)!.stage_key).toBe('ops');
    // A new request on v2 has a single 'only' stage.
    const fresh = await newTask();
    await start(fresh, 100, v2);
    const v = await asUser(t, t.alice, () => approvals.forTask(fresh));
    expect(v!.instance.stages.map((s) => s.key)).toEqual(['only']);
    // The published v1 is frozen.
    await expect(
      pool('app_migrator').query(`UPDATE app.approval_definition_version SET spec = '{"stages":[{}]}' WHERE id = $1`, [v1]),
    ).rejects.toMatchObject({ constraint: 'approval_definition_version_frozen' });
  });

  it('takes a named deadline (SLA policy) from the shared library when a request starts, live', async () => {
    const { rows } = await pool('app_migrator').query<{ id: string }>(
      `INSERT INTO app.sla_policy (tenant_id, name, name_ar, target_minutes, warning_percent, escalation)
       VALUES ($1, 'Urgent', 'عاجلة', 240, 50, $2) RETURNING id`,
      [t.tenantId, JSON.stringify([{ type: 'user', userId: u.director }])],
    );
    const policyId = rows[0]!.id;
    const vp = await publish({ stages: [{ key: 'manager', name: 'Line manager', approvers: [{ type: 'manager_of_requester' }], slaPolicyId: policyId }] }, 'named-sla');
    const taskId = await newTask();
    const { stepId } = await start(taskId, 100, vp);
    const opened = (await lastEvents(taskId, 'approval.step_opened')).at(-1)!;
    expect(opened.payload).toMatchObject({ sla_minutes: 240, sla_warning_percent: 50 });
    // The policy's escalation applies to the stage.
    expect(await asWorker(t, () => approvals.escalateStep(stepId))).toBe(true);
    expect((await asUser(t, u.director!, () => approvals.inbox())).some((i) => i.stepId === stepId)).toBe(true);
    // The library lists where it is used.
    const list = await asUser(t, t.bob, () => approvals.listSlaPolicies());
    expect(list.find((p) => p.id === policyId)).toMatchObject({ name: 'Urgent', targetMinutes: 240, usedBy: [{ code: 'named-sla', name: 'Purchase' }] });
    // A change to the policy reaches the next request on the same published version.
    await pool('app_migrator').query(`UPDATE app.sla_policy SET target_minutes = 120 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, policyId]);
    const next = await newTask();
    await start(next, 100, vp);
    expect((await lastEvents(next, 'approval.step_opened')).at(-1)!.payload).toMatchObject({ sla_minutes: 120 });
  });

  it('lets approvers see the task through RLS only while they are (or were) approvers', async () => {
    const taskId = await newTask();
    await start(taskId, 100);
    const seen = (userId: string) =>
      asUser(t, userId, async () => {
        return (await currentTx().query('SELECT 1 FROM app.task WHERE id = $1', [taskId])).rowCount;
      }, { companyIds: [t.companyA] });
    expect(await seen(u.manager!)).toBe(1);
    expect(await seen(u.fin1!)).toBe(0);
  });
});
