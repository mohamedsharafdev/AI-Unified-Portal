import { Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { z } from 'zod';
import { invalid } from '../shared/errors/domain-error';
import { BusinessCalendar, type WorkingHours, workingHoursSchema } from './business-time';

interface TimerRow {
  id: string;
  task_id: string;
  scope: 'task' | 'stage';
  stage_ref: string | null;
  calendar_id: string;
  target_minutes: number;
  warning_percent: number;
  state: string;
  due_at: Date;
  warning_at: Date;
  warned_at: Date | null;
  remaining_seconds: string | null;
  pause_states: string[] | null;
}

/** Working hours given to some departments or people (not the main working week). */
export interface CalendarView {
  id: string;
  name: string;
  timezone: string;
  workingHours: WorkingHours;
  units: { id: string; name: string; nameAr: string | null }[];
  users: { id: string; name: string }[];
  version: number;
}

export const calendarInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    timezone: z.string().min(1).max(64),
    workingHours: z.record(z.string(), z.unknown()),
    unitIds: z.array(z.string().uuid()).max(500).default([]),
    userIds: z.array(z.string().uuid()).max(500).default([]),
  })
  .strict();
export type CalendarInput = z.infer<typeof calendarInput>;

export interface TimerView {
  id: string;
  scope: 'task' | 'stage';
  stageRef: string | null;
  state: string;
  startedAt: string;
  dueAt: string;
  breached: boolean;
  breachedAt: string | null;
  stoppedAt: string | null;
}

/**
 * A module's say on whether one of its items takes the deadline set for its priority when no
 * SLA rule covers it (for example only memo copies sent for action, and only without a due date).
 */
export type PriorityDeadlineGate = (tx: PoolClient, tenantId: string, taskId: string) => Promise<boolean>;
const priorityGates = new Map<string, PriorityDeadlineGate>();

/** Lets items of a class take the deadline set for their priority (Studio > Library > Deadlines). */
export function allowDeadlinesByPriority(sysClassName: string, gate: PriorityDeadlineGate): void {
  priorityGates.set(sysClassName, gate);
}

/**
 * SLA engine. Attaches to task_id only. Timers run on business time of a
 * calendar; pauses store the remaining business seconds and resume recomputes
 * the deadline, so a pause never "uses up" SLA time. Breaches and warnings are
 * detected by app.sla_scan() in the worker.
 */
@Injectable()
export class SlaService {
  private readonly logger = new Logger(SlaService.name);

  // ---------------------------------------------------------------- configuration

  async createCalendar(input: { code: string; name: string; timezone: string; workingHours: WorkingHours; isDefault?: boolean; holidays?: { day: string; name: string }[] }): Promise<string> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const wh = workingHoursSchema.safeParse(input.workingHours);
    if (!wh.success) throw invalid('calendar_invalid', 'Working hours are not valid', wh.error.issues);
    new BusinessCalendar(input.timezone, wh.data, new Set()); // validates the time zone
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO app.business_calendar (tenant_id, code, name, timezone, working_hours, is_default) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [tenantId, input.code, input.name, input.timezone, JSON.stringify(wh.data), input.isDefault ?? false],
    );
    const id = rows[0]!.id;
    for (const h of input.holidays ?? []) {
      await tx.query(`INSERT INTO app.calendar_holiday (tenant_id, calendar_id, day, name) VALUES ($1, $2, $3, $4)`, [tenantId, id, h.day, h.name]);
    }
    return id;
  }

  /** The tenant's default calendar (working week, time zone, holidays), or null when none is set up. */
  async defaultCalendar(): Promise<{ id: string; timezone: string; workingHours: WorkingHours; holidays: { day: string; name: string }[] } | null> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query<{ id: string; timezone: string; working_hours: WorkingHours }>(
      `SELECT id, timezone, working_hours FROM app.business_calendar WHERE tenant_id = $1 AND is_default`,
      [tenantId],
    );
    const c = rows[0];
    if (!c) return null;
    const h = await tx.query<{ day: string; name: string }>(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, name FROM app.calendar_holiday WHERE tenant_id = $1 AND calendar_id = $2 ORDER BY day`,
      [tenantId, c.id],
    );
    return { id: c.id, timezone: c.timezone, workingHours: c.working_hours, holidays: h.rows };
  }

  /**
   * Sets the default calendar's time zone and working week (creating the calendar when
   * the tenant has none). Running timers keep their due times; new timers use the new week.
   */
  async setDefaultCalendar(input: { timezone: string; workingHours: WorkingHours }): Promise<void> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const wh = workingHoursSchema.safeParse(input.workingHours);
    if (!wh.success) throw invalid('calendar_invalid', 'Working hours are not valid', wh.error.issues);
    try {
      new BusinessCalendar(input.timezone, wh.data, new Set());
    } catch {
      throw invalid('calendar_timezone', 'Unknown time zone');
    }
    const r = await tx.query(`UPDATE app.business_calendar SET timezone = $2, working_hours = $3 WHERE tenant_id = $1 AND is_default`, [
      tenantId,
      input.timezone,
      JSON.stringify(wh.data),
    ]);
    if (!r.rowCount) await this.createCalendar({ code: 'default', name: 'Working week', timezone: input.timezone, workingHours: wh.data, isDefault: true });
  }

  /** Adds (or renames) a holiday on the default calendar. */
  async setHoliday(day: string, name: string): Promise<void> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw invalid('holiday_day', 'Holiday date is not valid');
    const label = name.trim();
    if (!label || label.length > 200) throw invalid('holiday_name', 'Give the holiday a name (up to 200 characters)');
    const id = await this.defaultCalendarId(tx, tenantId);
    if (!id) throw invalid('calendar_missing', 'Set up the working week first');
    await tx.query(
      `INSERT INTO app.calendar_holiday (tenant_id, calendar_id, day, name) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, calendar_id, day) DO UPDATE SET name = EXCLUDED.name`,
      [tenantId, id, day, label],
    );
  }

  async removeHoliday(day: string): Promise<void> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const id = await this.defaultCalendarId(tx, tenantId);
    if (id) await tx.query(`DELETE FROM app.calendar_holiday WHERE tenant_id = $1 AND calendar_id = $2 AND day = $3`, [tenantId, id, day]);
  }

  // ---------------------------------------------------------------- other working hours (per department or person)

  /** Every calendar but the main working week, with the departments and people it is given to. */
  async otherCalendars(): Promise<CalendarView[]> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query<{ id: string; name: string; timezone: string; working_hours: WorkingHours; version: number; units: CalendarView['units']; users: CalendarView['users'] }>(
      `SELECT c.id, c.name, c.timezone, c.working_hours, c.version,
              coalesce((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'nameAr', o.name_ar) ORDER BY o.name)
                          FROM app.calendar_assignment a JOIN app.org_unit o ON o.tenant_id = a.tenant_id AND o.id = a.unit_id
                         WHERE a.tenant_id = c.tenant_id AND a.calendar_id = c.id), '[]'::jsonb) AS units,
              coalesce((SELECT jsonb_agg(jsonb_build_object('id', u.id, 'name', u.display_name) ORDER BY u.display_name)
                          FROM app.calendar_assignment a JOIN app.app_user u ON u.tenant_id = a.tenant_id AND u.id = a.user_id
                         WHERE a.tenant_id = c.tenant_id AND a.calendar_id = c.id), '[]'::jsonb) AS users
         FROM app.business_calendar c WHERE c.tenant_id = $1 AND NOT c.is_default ORDER BY c.name`,
      [tenantId],
    );
    return rows.map((r) => ({ id: r.id, name: r.name, timezone: r.timezone, workingHours: r.working_hours, units: r.units, users: r.users, version: r.version }));
  }

  /**
   * Creates (no id) or changes a calendar for some departments or people. A department or person
   * moved here leaves the calendar it had; the main working week is changed elsewhere.
   */
  async saveOtherCalendar(id: string | null, input: CalendarInput): Promise<CalendarView[]> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const wh = workingHoursSchema.safeParse(input.workingHours);
    if (!wh.success) throw invalid('calendar_invalid', 'Working hours are not valid', wh.error.issues);
    try {
      new BusinessCalendar(input.timezone, wh.data, new Set());
    } catch {
      throw invalid('calendar_timezone', 'Unknown time zone');
    }
    const name = input.name.trim();
    if (!name || name.length > 100) throw invalid('calendar_name', 'Give the working hours a name (up to 100 characters)');
    let calId = id;
    try {
      if (calId) {
        const r = await tx.query(`UPDATE app.business_calendar SET name = $3, timezone = $4, working_hours = $5 WHERE tenant_id = $1 AND id = $2 AND NOT is_default`, [
          tenantId,
          calId,
          name,
          input.timezone,
          JSON.stringify(wh.data),
        ]);
        if (!r.rowCount) throw invalid('calendar_unknown', 'These working hours no longer exist');
      } else {
        const r = await tx.query<{ id: string }>(
          `INSERT INTO app.business_calendar (tenant_id, code, name, timezone, working_hours) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [tenantId, `cal-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, input.timezone, JSON.stringify(wh.data)],
        );
        calId = r.rows[0]!.id;
      }
      await tx.query(`DELETE FROM app.calendar_assignment WHERE tenant_id = $1 AND (calendar_id = $2 OR unit_id = ANY ($3::uuid[]) OR user_id = ANY ($4::uuid[]))`, [
        tenantId,
        calId,
        input.unitIds,
        input.userIds,
      ]);
      await tx.query(
        `INSERT INTO app.calendar_assignment (tenant_id, calendar_id, unit_id) SELECT $1, $2, x FROM unnest($3::uuid[]) x`,
        [tenantId, calId, input.unitIds],
      );
      await tx.query(
        `INSERT INTO app.calendar_assignment (tenant_id, calendar_id, user_id) SELECT $1, $2, x FROM unnest($3::uuid[]) x`,
        [tenantId, calId, input.userIds],
      );
    } catch (e) {
      if ((e as { code?: string }).code === '23503') throw invalid('calendar_target_unknown', 'A department or person was not found');
      throw e;
    }
    return this.otherCalendars();
  }

  /** Removes working hours of some departments or people; they go back to the main working week. Running deadlines keep their times. */
  async removeOtherCalendar(id: string): Promise<CalendarView[]> {
    try {
      await currentTx().query(`SELECT app.calendar_remove($1)`, [id]);
    } catch (e) {
      if ((e as { code?: string }).code === '23503') throw invalid('calendar_in_use', 'An SLA rule uses these working hours');
      throw e;
    }
    return this.otherCalendars();
  }

  async createDefinition(input: { code: string; name: string; targetMinutes: number; warningPercent?: number; calendarId: string; pauseStates?: string[] }): Promise<string> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO app.sla_definition (tenant_id, code, name, target_minutes, warning_percent, calendar_id, pause_states)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [tenantId, input.code, input.name, input.targetMinutes, input.warningPercent ?? 75, input.calendarId, input.pauseStates ?? ['on_hold']],
    );
    return rows[0]!.id;
  }

  async addMatrixRule(input: { sysClassName: string; priority?: number | null; companyId?: string | null; slaDefinitionId: string }): Promise<string> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO app.sla_matrix_rule (tenant_id, sys_class_name, priority, company_id, sla_definition_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, input.sysClassName, input.priority ?? null, input.companyId ?? null, input.slaDefinitionId],
    );
    return rows[0]!.id;
  }

  // ---------------------------------------------------------------- timers

  /** Starts the task-level timer chosen by the matrix (most specific rule wins). */
  async startTaskTimer(p: { taskId: string; sysClassName: string; priority: number; companyId: string; startedAt: Date }): Promise<string | null> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const cfg = await tx.query<{ sla_enabled: boolean }>(
      `SELECT sla_enabled FROM app.class_config WHERE tenant_id = $1 AND sys_class_name = $2`,
      [tenantId, p.sysClassName],
    );
    if (cfg.rows[0] && !cfg.rows[0].sla_enabled) return null;
    const rule = await tx.query<{ id: string; calendar_id: string; target_minutes: number; warning_percent: number }>(
      `SELECT d.id, d.calendar_id, d.target_minutes, d.warning_percent
         FROM app.sla_matrix_rule r JOIN app.sla_definition d ON d.tenant_id = r.tenant_id AND d.id = r.sla_definition_id
        WHERE r.tenant_id = $1 AND r.sys_class_name = $2 AND d.active
          AND (r.priority IS NULL OR r.priority = $3) AND (r.company_id IS NULL OR r.company_id = $4)
        ORDER BY (r.priority IS NOT NULL)::int + (r.company_id IS NOT NULL)::int DESC, (r.company_id IS NOT NULL) DESC
        LIMIT 1`,
      [tenantId, p.sysClassName, p.priority, p.companyId],
    );
    const d = rule.rows[0];
    if (!d) return this.startPriorityTimer(tx, tenantId, p);
    return this.insertTimer(tx, tenantId, {
      taskId: p.taskId,
      scope: 'task',
      stageRef: null,
      slaDefinitionId: d.id,
      calendarId: d.calendar_id,
      targetMinutes: d.target_minutes,
      warningPercent: d.warning_percent,
      startedAt: p.startedAt,
    });
  }

  /** No SLA rule covers the item: the deadline set for its priority, when its module opted in and agrees. */
  private async startPriorityTimer(tx: PoolClient, tenantId: string, p: { taskId: string; sysClassName: string; priority: number; startedAt: Date }): Promise<string | null> {
    const gate = priorityGates.get(p.sysClassName);
    if (!gate || !(await gate(tx, tenantId, p.taskId))) return null;
    const pol = await tx.query<{ target_minutes: number; warning_percent: number; remind_every_minutes: number | null; max_reminders: number }>(
      `SELECT target_minutes, warning_percent, remind_every_minutes, max_reminders FROM app.priority_deadline_for($1, $2::smallint)`,
      [tenantId, p.priority],
    );
    const d = pol.rows[0];
    const assignee = d
      ? (await tx.query<{ assigned_to: string | null }>(`SELECT assigned_to FROM app.task WHERE tenant_id = $1 AND id = $2`, [tenantId, p.taskId])).rows[0]?.assigned_to
      : null;
    const cal = d ? await this.calendarOfPeople(tx, tenantId, assignee ? [assignee] : []) : null;
    if (!d || !cal) return null;
    return this.insertTimer(tx, tenantId, {
      taskId: p.taskId,
      scope: 'task',
      stageRef: null,
      slaDefinitionId: null,
      calendarId: cal,
      targetMinutes: d.target_minutes,
      warningPercent: d.warning_percent,
      remindEveryMinutes: d.remind_every_minutes,
      maxReminders: d.max_reminders,
      startedAt: p.startedAt,
    });
  }

  /** Starts a stage timer (target from the approval stage) on the tenant's default calendar. */
  async startStageTimer(p: {
    taskId: string;
    stepId: string;
    targetMinutes: number;
    warningPercent?: number;
    remindEveryMinutes?: number | null;
    maxReminders?: number;
    /** Who must act: when they all work on the same calendar, the deadline counts on it. */
    approvers?: string[];
    startedAt: Date;
  }): Promise<string | null> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const cal = await this.calendarOfPeople(tx, tenantId, p.approvers ?? []);
    if (!cal) {
      this.logger.warn(`tenant ${tenantId} has no default calendar; stage SLA for step ${p.stepId} not started`);
      return null;
    }
    return this.insertTimer(tx, tenantId, {
      taskId: p.taskId,
      scope: 'stage',
      stageRef: p.stepId,
      slaDefinitionId: null,
      calendarId: cal,
      targetMinutes: p.targetMinutes,
      warningPercent: p.warningPercent ?? 75,
      remindEveryMinutes: p.remindEveryMinutes ?? null,
      maxReminders: p.maxReminders ?? 0,
      startedAt: p.startedAt,
    });
  }

  async stopStageTimer(taskId: string, stepId: string): Promise<void> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const r = await tx.query(
      `UPDATE app.task_sla SET state = 'met', stopped_at = now(), paused_at = NULL, remaining_seconds = NULL
        WHERE tenant_id = $1 AND scope = 'stage' AND stage_ref = $2 AND state IN ('running', 'paused')`,
      [tenantId, stepId],
    );
    if (r.rowCount === 0) {
      // Closed before its start event was processed (events can be retried out of order):
      // leave a stopped tombstone so a late start does not create a live timer.
      const cal = await this.defaultCalendarId(tx, tenantId);
      if (cal) {
        await tx.query(
          `INSERT INTO app.task_sla (tenant_id, task_id, scope, stage_ref, calendar_id, target_minutes, warning_percent, state,
                                     started_at, due_at, warning_at, stopped_at)
           VALUES ($1, $2, 'stage', $3, $4, 1, 75, 'met', now(), now(), now(), now())
           ON CONFLICT (tenant_id, stage_ref) WHERE scope = 'stage' DO NOTHING`,
          [tenantId, taskId, stepId, cal],
        );
      }
    }
  }

  /** Pauses the live task timer; returns false when there is nothing to pause. */
  async pause(taskId: string, reason: string, at = new Date()): Promise<boolean> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const t = await this.liveTaskTimer(tx, tenantId, taskId, 'running');
    if (!t) return false;
    const cal = await this.calendar(tx, tenantId, t.calendar_id);
    const remaining = cal.businessSecondsBetween(at, t.due_at);
    await tx.query(
      `UPDATE app.task_sla SET state = 'paused', paused_at = $3, remaining_seconds = $4 WHERE tenant_id = $1 AND id = $2`,
      [tenantId, t.id, at, remaining],
    );
    await tx.query(`INSERT INTO app.task_sla_pause (tenant_id, task_sla_id, paused_at, reason) VALUES ($1, $2, $3, $4)`, [
      tenantId,
      t.id,
      at,
      reason,
    ]);
    return true;
  }

  /** Resumes a paused task timer and moves its deadlines by the paused business time. */
  async resume(taskId: string, at = new Date()): Promise<boolean> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const t = await this.liveTaskTimer(tx, tenantId, taskId, 'paused');
    if (!t) return false;
    const cal = await this.calendar(tx, tenantId, t.calendar_id);
    const remaining = Number(t.remaining_seconds ?? 0);
    const due = cal.addBusinessSeconds(at, remaining);
    const warningBefore = Math.floor((t.target_minutes * 60 * (100 - t.warning_percent)) / 100);
    const warningAt = t.warned_at ? t.warning_at : cal.addBusinessSeconds(at, Math.max(0, remaining - warningBefore));
    await tx.query(
      `UPDATE app.task_sla SET state = 'running', paused_at = NULL, remaining_seconds = NULL, due_at = $3,
              warning_at = LEAST($4::timestamptz, $3::timestamptz)
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, t.id, due, warningAt],
    );
    await tx.query(`UPDATE app.task_sla_pause SET resumed_at = $3 WHERE tenant_id = $1 AND task_sla_id = $2 AND resumed_at IS NULL`, [
      tenantId,
      t.id,
      at,
    ]);
    return true;
  }

  async stopTaskTimer(taskId: string, outcome: 'met' | 'cancelled'): Promise<void> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    await tx.query(
      `UPDATE app.task_sla SET state = $3, stopped_at = now(), paused_at = NULL, remaining_seconds = NULL
        WHERE tenant_id = $1 AND task_id = $2 AND scope = 'task' AND state IN ('running', 'paused')`,
      [tenantId, taskId, outcome],
    );
    await tx.query(
      `UPDATE app.task_sla_pause p SET resumed_at = now() FROM app.task_sla s
        WHERE p.tenant_id = $1 AND s.tenant_id = p.tenant_id AND s.id = p.task_sla_id AND s.task_id = $2 AND p.resumed_at IS NULL`,
      [tenantId, taskId],
    );
  }

  /** Pause states of the task timer's definition (empty for no live timer). */
  async pauseStatesFor(taskId: string): Promise<string[]> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query<{ pause_states: string[] }>(
      `SELECT d.pause_states FROM app.task_sla s JOIN app.sla_definition d ON d.tenant_id = s.tenant_id AND d.id = s.sla_definition_id
        WHERE s.tenant_id = $1 AND s.task_id = $2 AND s.scope = 'task' AND s.state IN ('running', 'paused')`,
      [tenantId, taskId],
    );
    return rows[0]?.pause_states ?? [];
  }

  async timersFor(taskId: string): Promise<TimerView[]> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query(
      `SELECT id, scope, stage_ref, state, started_at, due_at, breached_at, stopped_at FROM app.task_sla
        WHERE tenant_id = $1 AND task_id = $2 ORDER BY started_at, id`,
      [tenantId, taskId],
    );
    return rows.map((r) => ({
      id: r.id,
      scope: r.scope,
      stageRef: r.stage_ref,
      state: r.state,
      startedAt: r.started_at.toISOString(),
      dueAt: r.due_at.toISOString(),
      breached: r.breached_at !== null,
      breachedAt: r.breached_at?.toISOString() ?? null,
      stoppedAt: r.stopped_at?.toISOString() ?? null,
    }));
  }

  /** The running deadline of each item asked for (scope task), for lists such as the inbox. At most 200 ids. */
  async liveDeadlines(ids: string[]): Promise<Record<string, { startedAt: string; warningAt: string; dueAt: string }>> {
    const unique = [...new Set(ids)].filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 200);
    if (!unique.length) return {};
    const { rows } = await currentTx().query<{ task_id: string; started_at: Date; warning_at: Date; due_at: Date }>(
      `SELECT task_id, started_at, warning_at, due_at FROM app.task_sla
        WHERE tenant_id = $1 AND task_id = ANY ($2::uuid[]) AND scope = 'task' AND state = 'running'`,
      [currentDbContext().tenantId, unique],
    );
    return Object.fromEntries(
      rows.map((r) => [r.task_id, { startedAt: r.started_at.toISOString(), warningAt: r.warning_at.toISOString(), dueAt: r.due_at.toISOString() }]),
    );
  }

  // ---------------------------------------------------------------- internals

  private async insertTimer(
    tx: PoolClient,
    tenantId: string,
    p: {
      taskId: string;
      scope: 'task' | 'stage';
      stageRef: string | null;
      slaDefinitionId: string | null;
      calendarId: string;
      targetMinutes: number;
      warningPercent: number;
      remindEveryMinutes?: number | null;
      maxReminders?: number;
      startedAt: Date;
    },
  ): Promise<string | null> {
    const cal = await this.calendar(tx, tenantId, p.calendarId);
    const due = cal.addBusinessSeconds(p.startedAt, p.targetMinutes * 60);
    const warning = cal.addBusinessSeconds(p.startedAt, Math.floor((p.targetMinutes * 60 * p.warningPercent) / 100));
    const conflictTarget = p.scope === 'task' ? `(tenant_id, task_id) WHERE scope = 'task' AND state IN ('running', 'paused')` : `(tenant_id, stage_ref) WHERE scope = 'stage'`;
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO app.task_sla (tenant_id, task_id, scope, stage_ref, sla_definition_id, calendar_id, target_minutes, warning_percent,
                                 started_at, due_at, warning_at, remind_every_minutes, max_reminders)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT ${conflictTarget} DO NOTHING RETURNING id`,
      [
        tenantId,
        p.taskId,
        p.scope,
        p.stageRef,
        p.slaDefinitionId,
        p.calendarId,
        p.targetMinutes,
        p.warningPercent,
        p.startedAt,
        due,
        warning,
        p.maxReminders ? (p.remindEveryMinutes ?? null) : null,
        p.maxReminders && p.remindEveryMinutes ? p.maxReminders : 0,
      ],
    );
    return rows[0]?.id ?? null;
  }

  private async liveTaskTimer(tx: PoolClient, tenantId: string, taskId: string, state: 'running' | 'paused'): Promise<TimerRow | undefined> {
    const { rows } = await tx.query<TimerRow>(
      `SELECT * FROM app.task_sla WHERE tenant_id = $1 AND task_id = $2 AND scope = 'task' AND state = $3 FOR UPDATE`,
      [tenantId, taskId, state],
    );
    return rows[0];
  }

  /** The calendar everyone given works on, or the main working week when they differ (or nobody is given). */
  private async calendarOfPeople(tx: PoolClient, tenantId: string, people: string[]): Promise<string | null> {
    if (people.length) {
      const { rows } = await tx.query<{ id: string | null }>(
        `SELECT DISTINCT app.calendar_of_user($1, x) AS id FROM unnest($2::uuid[]) x`,
        [tenantId, people],
      );
      if (rows.length === 1 && rows[0]!.id) return rows[0]!.id;
    }
    return this.defaultCalendarId(tx, tenantId);
  }

  private async defaultCalendarId(tx: PoolClient, tenantId: string): Promise<string | null> {
    const { rows } = await tx.query<{ id: string }>(`SELECT id FROM app.business_calendar WHERE tenant_id = $1 AND is_default`, [tenantId]);
    return rows[0]?.id ?? null;
  }

  private async calendar(tx: PoolClient, tenantId: string, calendarId: string): Promise<BusinessCalendar> {
    const c = await tx.query<{ timezone: string; working_hours: WorkingHours }>(
      `SELECT timezone, working_hours FROM app.business_calendar WHERE tenant_id = $1 AND id = $2`,
      [tenantId, calendarId],
    );
    const row = c.rows[0];
    if (!row) throw new Error(`Calendar ${calendarId} not found`);
    const h = await tx.query<{ day: string }>(
      `SELECT to_char(h.day, 'YYYY-MM-DD') AS day FROM app.calendar_holiday h
        WHERE h.tenant_id = $1
          AND (h.calendar_id = $2 OR h.calendar_id = (SELECT c.id FROM app.business_calendar c WHERE c.tenant_id = $1 AND c.is_default))`,
      [tenantId, calendarId],
    );
    return new BusinessCalendar(row.timezone, row.working_hours, new Set(h.rows.map((r) => r.day)));
  }
}
