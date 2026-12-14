import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApprovalConsumer } from '../../src/platform/approval/approval.consumer';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { SlaConsumer } from '../../src/platform/sla/sla.consumer';
import { SlaScannerService } from '../../src/platform/sla/sla-scanner.service';
import { SlaService } from '../../src/platform/sla/sla.service';
import { loadConfig } from '../../src/platform/shared/config/config';
import { closePools, createTenant, inTx, insertTask, pool, type TenantFixture, userCtx } from '../support/db';
import { addUsers, asUser, asWorker, closeDatabase, database, lastEvents } from '../support/engine';
import { EventPump } from '../support/pump';

const sla = new SlaService();
const approvals = new ApprovalService();
const MIN = 60_000;

describe('SLA engine (contract: test_dummy class)', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  let pump: EventPump;
  let scanner: SlaScannerService;

  const admin = { roles: ['platform.sla_admin', 'platform.catalog_admin'] };
  const newTask = (over: { priority?: number; companyId?: string; state?: string } = {}) =>
    inTx(pool('app_rw'), userCtx(t, t.alice, { companyIds: [t.companyA, t.companyB] }), async (c) => {
      const r = await insertTask(c, t.tenantId, { companyId: over.companyId ?? t.companyA, openedBy: t.alice, state: over.state, priority: over.priority });
      return r.id;
    });
  const setState = (taskId: string, state: string) =>
    inTx(pool('app_rw'), userCtx(t, t.alice, { companyIds: [t.companyA, t.companyB] }), (c) =>
      c.query(`UPDATE app.task SET state = $2 WHERE id = $1`, [taskId, state]),
    );
  const timers = (taskId: string) => asWorker(t, () => sla.timersFor(taskId));
  /** Moves a running timer into the past so its deadline has passed. */
  const forceDue = (taskId: string, scope = 'task') =>
    pool('app_migrator').query(
      `UPDATE app.task_sla SET started_at = now() - interval '2 hours', warning_at = now() - interval '2 seconds',
              due_at = now() - interval '1 second'
        WHERE task_id = $1 AND scope = $2 AND state = 'running'`,
      [taskId, scope],
    );

  beforeAll(async () => {
    t = await createTenant('sla');
    u = await addUsers(t, ['manager', 'director', 'admin2']);
    await pool('app_migrator').query(`UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.alice, u.manager]);
    const all = [['00:00', '24:00']] as [string, string][];
    await asUser(t, t.bob, async () => {
      const cal = await sla.createCalendar({
        code: 'always', name: '24x7', timezone: 'UTC', isDefault: true,
        workingHours: { mon: all, tue: all, wed: all, thu: all, fri: all, sat: all, sun: all },
      });
      const p4 = await sla.createDefinition({ code: 'p4', name: 'P4 60m', targetMinutes: 60, calendarId: cal });
      const p1 = await sla.createDefinition({ code: 'p1', name: 'P1 15m', targetMinutes: 15, calendarId: cal });
      const bco = await sla.createDefinition({ code: 'bco', name: 'Company B 30m', targetMinutes: 30, calendarId: cal });
      await sla.addMatrixRule({ sysClassName: 'test_dummy', slaDefinitionId: p4 });
      await sla.addMatrixRule({ sysClassName: 'test_dummy', priority: 1, slaDefinitionId: p1 });
      await sla.addMatrixRule({ sysClassName: 'test_dummy', companyId: t.companyB, slaDefinitionId: bco });
    }, admin);
    pump = new EventPump();
    new SlaConsumer(pump.registry, sla).onModuleInit();
    new ApprovalConsumer(pump.registry, approvals).onModuleInit();
    // Ignore other tenants' backlog: the scanner works across tenants.
    scanner = new SlaScannerService(database(), loadConfig());
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('starts the matrix timer on task creation, most specific rule first', async () => {
    const a = await newTask();
    const b = await newTask({ priority: 1 });
    const c = await newTask({ companyId: t.companyB });
    await pump.drain(t.tenantId);
    const mins = async (id: string) => {
      const [tm] = await timers(id);
      return (Date.parse(tm!.dueAt) - Date.parse(tm!.startedAt)) / MIN;
    };
    expect(await mins(a)).toBe(60);
    expect(await mins(b)).toBe(15);
    expect(await mins(c)).toBe(30);
  });

  it('does not start a timer for drafts until they are submitted', async () => {
    const d = await newTask({ state: 'draft' });
    await pump.drain(t.tenantId);
    expect(await timers(d)).toEqual([]);
    await setState(d, 'open');
    await pump.drain(t.tenantId);
    expect((await timers(d))[0]).toMatchObject({ state: 'running', scope: 'task' });
  });

  it('pauses and resumes without consuming SLA time (business-time math)', async () => {
    const id = await newTask();
    await pump.drain(t.tenantId);
    const [before] = await timers(id);
    const t0 = new Date(Date.parse(before!.startedAt) + 10 * MIN);
    await asWorker(t, () => sla.pause(id, 'test', t0));
    expect((await timers(id))[0]!.state).toBe('paused');
    await asWorker(t, () => sla.resume(id, new Date(t0.getTime() + 45 * MIN)));
    const [after] = await timers(id);
    expect(after!.state).toBe('running');
    expect(Date.parse(after!.dueAt) - Date.parse(before!.dueAt)).toBe(45 * MIN);
  });

  it('pauses on hold and resumes from events', async () => {
    const id = await newTask();
    await pump.drain(t.tenantId);
    await setState(id, 'on_hold');
    await pump.drain(t.tenantId);
    expect((await timers(id))[0]!.state).toBe('paused');
    await setState(id, 'in_progress');
    await pump.drain(t.tenantId);
    expect((await timers(id))[0]!.state).toBe('running');
    await setState(id, 'resolved');
    await pump.drain(t.tenantId);
    expect((await timers(id))[0]!.state).toBe('met');
  });

  it('fires warning and breach once each, even with parallel scanners', async () => {
    const id = await newTask();
    await pump.drain(t.tenantId);
    await forceDue(id);
    const fired = await Promise.all([scanner.scanAll(), scanner.scanAll(), scanner.scanAll()]);
    // A timer found already past its deadline fires only the breach (the warning is implied).
    expect(fired.reduce((a, b) => a + b, 0)).toBe(1);
    const ev = (await lastEvents(id, 'sla.')).map((e) => e.event_type);
    expect([...ev].sort()).toEqual(['sla.breached.v1']);
    expect(await scanner.scanAll()).toBe(0);
    expect((await timers(id))[0]!.breached).toBe(true);
  });

  it('fires the warning once before the breach', async () => {
    const id = await newTask();
    await pump.drain(t.tenantId);
    await pool('app_migrator').query(
      `UPDATE app.task_sla SET started_at = now() - interval '50 minutes', warning_at = now() - interval '1 second',
              due_at = now() + interval '10 minutes' WHERE task_id = $1`,
      [id],
    );
    await Promise.all([scanner.scanAll(), scanner.scanAll()]);
    await scanner.scanAll();
    expect((await lastEvents(id, 'sla.')).map((e) => e.event_type)).toEqual(['sla.warning.v1']);
  });

  it('cancels the timer when the task is cancelled', async () => {
    const id = await newTask();
    await pump.drain(t.tenantId);
    await setState(id, 'cancelled');
    await pump.drain(t.tenantId);
    expect((await timers(id))[0]!.state).toBe('cancelled');
  });

  it('runs stage SLAs, escalates on breach, and pauses the request SLA while returned', async () => {
    const def = await asUser(t, t.bob, () =>
      approvals.createDefinitionVersion('sla-flow', 'SLA flow', {
        stages: [
          { key: 'manager', name: 'Manager', approvers: [{ type: 'manager_of_requester' }], slaMinutes: 30,
            escalation: { approvers: [{ type: 'user', userId: u.director }] } },
        ],
      }), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(def.versionId), admin);
    const id = await newTask();
    const { stepId } = await asUser(t, t.alice, () =>
      approvals.start({ taskId: id, definitionVersionId: def.versionId, requesterId: t.alice, context: {} }),
    );
    await pump.drain(t.tenantId);
    const stage = (await timers(id)).find((x) => x.scope === 'stage')!;
    expect(stage).toMatchObject({ stageRef: stepId, state: 'running' });
    expect((Date.parse(stage.dueAt) - Date.parse(stage.startedAt)) / MIN).toBe(30);

    // Stage SLA breached -> approval escalation adds the director.
    await forceDue(id, 'stage');
    await scanner.scanAll();
    await pump.drain(t.tenantId);
    expect((await lastEvents(id, 'approval.escalated')).length).toBe(1);
    const inbox = await asUser(t, u.director!, () => approvals.inbox());
    expect(inbox.some((i) => i.stepId === stepId)).toBe(true);

    // Return pauses the request SLA, resubmit resumes it; the returned stage timer stops.
    await asUser(t, u.director!, () => approvals.decide({ taskId: id, stepId, decision: 'return', comment: 'More info' }));
    await pump.drain(t.tenantId);
    let all = await timers(id);
    expect(all.find((x) => x.scope === 'task')!.state).toBe('paused');
    expect(all.find((x) => x.stageRef === stepId)!.state).toBe('met');
    const { stepId: step2 } = await asUser(t, t.alice, () => approvals.resubmit(id));
    await pump.drain(t.tenantId);
    all = await timers(id);
    expect(all.find((x) => x.scope === 'task')!.state).toBe('running');
    expect(all.find((x) => x.stageRef === step2)!.state).toBe('running');
  });

  it('gives a stage with no time of its own the deadline set for the priority, and reminds again while late', async () => {
    const m = pool('app_migrator');
    const pol = (
      await m.query<{ id: string }>(
        `INSERT INTO app.sla_policy (tenant_id, name, target_minutes, warning_percent, remind_every_minutes, max_reminders)
         VALUES ($1, 'High 45m', 45, 80, 60, 2) RETURNING id`,
        [t.tenantId],
      )
    ).rows[0]!.id;
    await m.query(`INSERT INTO app.priority_deadline (tenant_id, priority, sla_policy_id) VALUES ($1, 2, $2)`, [t.tenantId, pol]);
    const def = await asUser(t, t.bob, () =>
      approvals.createDefinitionVersion('prio-flow', 'Priority flow', {
        stages: [{ key: 'manager', name: 'Manager', approvers: [{ type: 'manager_of_requester' }] }],
      }), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(def.versionId), admin);
    const start = async (priority: number) => {
      const id = await newTask({ priority });
      await asUser(t, t.alice, () => approvals.start({ taskId: id, definitionVersionId: def.versionId, requesterId: t.alice, context: {} }));
      await pump.drain(t.tenantId);
      return id;
    };
    // Priority 2 has a deadline: 45 minutes, warned at 80%.
    const high = await start(2);
    const stage = (await timers(high)).find((x) => x.scope === 'stage')!;
    expect((Date.parse(stage.dueAt) - Date.parse(stage.startedAt)) / MIN).toBe(45);
    // Priority 3 has none: the stage runs without a deadline.
    const moderate = await start(3);
    expect((await timers(moderate)).filter((x) => x.scope === 'stage')).toEqual([]);

    // Late: the breach, then one reminder an hour, twice, and no more.
    await forceDue(high, 'stage');
    await scanner.scanAll();
    const row = async () =>
      (await m.query(`SELECT reminders_sent, next_reminder_at FROM app.task_sla WHERE task_id = $1 AND scope = 'stage'`, [high])).rows[0];
    expect((await row()).next_reminder_at).toEqual(expect.any(Date));
    for (let i = 0; i < 3; i++) {
      await m.query(`UPDATE app.task_sla SET next_reminder_at = now() - interval '1 second' WHERE task_id = $1 AND scope = 'stage' AND next_reminder_at IS NOT NULL`, [high]);
      await scanner.scanAll();
    }
    const reminders = (await lastEvents(high, 'sla.reminder')).length;
    expect(reminders).toBe(2);
    expect(await row()).toMatchObject({ reminders_sent: 2, next_reminder_at: null });
  });

  it("counts a stage deadline on the approver's own working hours: person, else department or the one above", async () => {
    const m = pool('app_migrator');
    const parent = (await m.query<{ id: string }>(`INSERT INTO app.org_unit (tenant_id, name) VALUES ($1, 'Ops') RETURNING id`, [t.tenantId])).rows[0]!.id;
    const child = (
      await m.query<{ id: string }>(`INSERT INTO app.org_unit (tenant_id, name, parent_id) VALUES ($1, 'Ops night', $2) RETURNING id`, [t.tenantId, parent])
    ).rows[0]!.id;
    await m.query(`UPDATE app.app_user SET org_unit_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, u.manager, child]);
    const weekdays = [['08:00', '12:00']] as [string, string][];
    const peopleAdmin = { roles: ['platform.sla_admin'] };
    const saved = await asUser(t, t.bob, () =>
      sla.saveOtherCalendar(null, { name: 'Ops shift', timezone: 'UTC', workingHours: { mon: weekdays }, unitIds: [parent], userIds: [] }), peopleAdmin);
    const shift = saved.find((c) => c.name === 'Ops shift')!;
    expect(shift.units.map((x) => x.name)).toEqual(['Ops']);
    const calOf = async (user: string) => (await m.query<{ id: string }>(`SELECT app.calendar_of_user($1, $2) AS id`, [t.tenantId, user])).rows[0]!.id;
    // The manager's department has none: the one above gives its hours.
    expect(await calOf(u.manager!)).toBe(shift.id);

    const def = await asUser(t, t.bob, () =>
      approvals.createDefinitionVersion('shift-flow', 'Shift flow', {
        stages: [{ key: 'manager', name: 'Manager', approvers: [{ type: 'manager_of_requester' }], slaMinutes: 60 }],
      }), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(def.versionId), admin);
    const id = await newTask();
    await asUser(t, t.alice, () => approvals.start({ taskId: id, definitionVersionId: def.versionId, requesterId: t.alice, context: {} }));
    await pump.drain(t.tenantId);
    const cal = (await m.query<{ calendar_id: string }>(`SELECT calendar_id FROM app.task_sla WHERE task_id = $1 AND scope = 'stage'`, [id])).rows[0]!;
    expect(cal.calendar_id).toBe(shift.id);

    // Removed: the department goes back to the main week; the running deadline keeps its time.
    await asUser(t, t.bob, () => sla.removeOtherCalendar(shift.id), peopleAdmin);
    expect(await calOf(u.manager!)).not.toBe(shift.id);
    expect((await m.query(`SELECT 1 FROM app.task_sla WHERE task_id = $1 AND scope = 'stage'`, [id])).rowCount).toBe(1);
  });

  it('skips classes whose SLA is disabled for the tenant', async () => {
    await pool('app_migrator').query(
      `INSERT INTO app.class_config (tenant_id, sys_class_name, sla_enabled) VALUES ($1, 'test_dummy', false)`,
      [t.tenantId],
    );
    const id = await newTask();
    await pump.drain(t.tenantId);
    expect(await timers(id)).toEqual([]);
    await pool('app_migrator').query(`DELETE FROM app.class_config WHERE tenant_id = $1`, [t.tenantId]);
  });
});
