import { Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import { ApprovalService, type DecisionGuard } from '../../platform/approval/public-api';
import { CatalogService } from '../../platform/catalog/public-api';
import { type FormSchema, RendererService } from '../../platform/renderer/public-api';
import { SlaService } from '../../platform/sla/public-api';
import { currentDbContext, currentTx } from '../../platform/shared/database/request-context';
import { conflict, forbidden, invalid, notFound } from '../../platform/shared/errors/domain-error';
import { checkStageEdits, type FieldAccess, viewForm, type Viewer } from '../../platform/shared/form-runtime/form-access';
import { BaseTaskService, type TaskDetail } from '../../platform/task/public-api';
import { parseCaseSettings } from './case-workflow.settings';
import { WORKFLOW_CASE } from './constants';

export const decisionBody = z
  .object({
    stepId: z.uuid(),
    decision: z.enum(['approve', 'reject', 'return', 'reassign', 'comment']),
    comment: z.string().max(4000).optional(),
    reassignTo: z.uuid().optional(),
    /** Changes to the fields this stage may edit. */
    formData: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const resubmitBody = z.object({ formData: z.record(z.string(), z.unknown()) }).strict();
export const fulfilmentBody = z.object({ outcome: z.enum(['done', 'not_done']), note: z.string().trim().max(4000).default('') }).strict();

export interface CaseStageView {
  stepId: string;
  stageKey: string;
  stageName: string;
  round: number;
  assignees: string[];
  openedAt: string;
  decision: string | null;
  decidedBy: string | null;
  onBehalfOf: string | null;
  comment: string;
  decidedAt: string | null;
  /** Stage deadline from the SLA engine (business time, moves with pauses). Null without a stage SLA. */
  dueAt: string | null;
  breached: boolean;
}

export interface FulfilmentView {
  taskId: string;
  number: string | null;
  itemKey: string;
  title: { en: string; ar?: string };
  instructions: { en: string; ar?: string } | null;
  assignmentGroupId: string | null;
  state: string;
  outcome: string | null;
  note: string;
  completedBy: string | null;
  closedAt: string | null;
}

export interface CaseView {
  task: TaskDetail;
  caseState: string;
  /** Who the current user is for this request, and what they may see and change. */
  viewer: Viewer['kind'];
  stageKey: string | null;
  fields: FieldAccess[];
  stages: CaseStageView[];
  fulfilment: FulfilmentView[];
}

/**
 * Case Workflow's request actions on top of the shared engines: the stage-aware
 * view of a request, an approver's decision with the fields their stage may edit,
 * the requester's resubmission after a return, and completing fulfilment tasks.
 */
@Injectable()
export class CaseWorkflowService implements DecisionGuard {
  readonly sysClassName = WORKFLOW_CASE;

  constructor(
    private readonly tasks: BaseTaskService,
    private readonly approvals: ApprovalService,
    private readonly catalog: CatalogService,
    private readonly renderer: RendererService,
    @Optional() private readonly sla?: SlaService,
  ) {}

  async view(taskId: string, locale = 'en'): Promise<CaseView> {
    const task = await this.tasks.get(taskId, locale);
    if (task.sysClassName !== WORKFLOW_CASE || !task.request || !task.form) throw notFound('Request');
    const c = await this.caseRow(taskId);
    const { viewer, stageKey } = await this.viewerFor(task, c.case_state);
    const full = viewer === 'reader' ? task.request.formData : c.form_data;
    const roles = currentDbContext().roles ?? [];
    const v: Viewer = viewer === 'approver' ? { kind: 'approver', stageKey: stageKey!, roles } : viewer === 'requester' ? { kind: 'requester' } : { kind: 'reader', roles };
    const fields = viewForm(task.form.fields, task.form.access, full, v);
    return { task, caseState: c.case_state, viewer, stageKey, fields, stages: await this.stages(taskId), fulfilment: await this.fulfilment(taskId, task.request.serviceVersionId) };
  }

  /** An approver's decision. Edits to stage-editable fields are saved first, in the same transaction. */
  async decide(taskId: string, input: z.infer<typeof decisionBody>): Promise<CaseView> {
    const pending = await this.approvals.myPendingStep(taskId);
    if (!pending || pending.stepId !== input.stepId) throw conflict('step_not_open', 'This step is no longer waiting for you');
    if (input.formData && Object.keys(input.formData).length && input.decision !== 'reassign') {
      const { form, row } = await this.formOf(taskId);
      const roles = currentDbContext().roles ?? [];
      const r = checkStageEdits(form.fields, form.access, row.form_data, input.formData, pending.stageKey, roles, false);
      const typeErrors = this.renderer.validateValues(form, Object.fromEntries(r.changed.map((k) => [k, r.merged[k]])));
      const errors = [...r.errors, ...typeErrors];
      if (errors.length) throw invalid('form_data_invalid', 'Some fields need attention', errors);
      if (r.changed.length) {
        await currentTx().query(`UPDATE app.workflow_case SET form_data = $3 WHERE tenant_id = $1 AND id = $2`, [currentDbContext().tenantId, taskId, JSON.stringify(r.merged)]);
      }
    }
    await this.approvals.decide({ taskId, stepId: input.stepId, decision: input.decision, comment: input.comment, reassignTo: input.reassignTo });
    return this.view(taskId);
  }

  /** Requester resubmits a returned request, with corrected answers. The workflow says where it resumes. */
  async resubmit(taskId: string, formData: Record<string, unknown>): Promise<CaseView> {
    const { tenantId, userId } = currentDbContext();
    const { form, row } = await this.formOf(taskId, true);
    if (row.opened_by !== userId) throw forbidden('not_requester', 'Only the requester can resubmit');
    if (row.case_state !== 'returned') throw conflict('case_not_returned', 'The request is not waiting for you');
    // Fields the requester never sees (filled by approvers) keep their values.
    const hidden = new Set(form.access?.submit?.hidden ?? []);
    const r = this.renderer.validateSubmission(form, formData, 'submit', await this.catalog.prefillFor(row.opened_by));
    if (!r.ok) throw invalid('form_data_invalid', 'Some fields need attention', r.errors);
    const kept = Object.fromEntries(Object.entries(row.form_data).filter(([k]) => hidden.has(k)));
    const data = { ...r.data, ...kept };
    await currentTx().query(`UPDATE app.workflow_case SET form_data = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, taskId, JSON.stringify(data)]);
    await this.approvals.resubmit(taskId, data);
    return this.view(taskId);
  }

  /** A member of the assigned group (or the assignee) completes a fulfilment task. */
  async completeFulfilment(taskId: string, input: z.infer<typeof fulfilmentBody>): Promise<void> {
    const tx = currentTx();
    const { tenantId, userId } = currentDbContext();
    const { rows } = await tx.query<{ state: string; outcome: string | null }>(
      `SELECT t.state, f.outcome FROM app.task t JOIN app.case_fulfilment f ON f.tenant_id = t.tenant_id AND f.id = t.id
        WHERE t.tenant_id = $1 AND t.id = $2 AND t.deleted_at IS NULL
          AND (t.assigned_to = $3 OR t.assignment_group_id = ANY ($4::uuid[]))
        FOR UPDATE OF t`,
      [tenantId, taskId, userId, currentDbContext().groupIds ?? []],
    );
    const t = rows[0];
    if (!t) throw notFound('Fulfilment task');
    if (t.outcome || t.state === 'closed' || t.state === 'cancelled') throw conflict('fulfilment_done', 'This task is already completed');
    if (input.outcome === 'not_done' && !input.note) throw invalid('comment_required', 'Say why the task could not be done');
    await tx.query(`UPDATE app.case_fulfilment SET outcome = $3, note = $4, completed_by = $5 WHERE tenant_id = $1 AND id = $2`, [tenantId, taskId, input.outcome, input.note, userId]);
    await tx.query(`UPDATE app.task SET state = 'closed', assigned_to = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, taskId, userId]);
  }

  /** Decision guard (approval engine extension point): an approval needs the stage's required fields. */
  async check(input: { taskId: string; stageKey: string; decision: string }): Promise<{ field: string; message: string }[]> {
    if (input.decision !== 'approve') return [];
    const { form, row } = await this.formOf(input.taskId);
    if (!form.access?.stages?.[input.stageKey]) return [];
    const r = checkStageEdits(form.fields, form.access, row.form_data, {}, input.stageKey, currentDbContext().roles ?? [], true);
    return r.errors.map((e) => ({ field: e.field, message: e.message }));
  }

  // ---------------------------------------------------------------- internals

  private async viewerFor(task: TaskDetail, caseState: string): Promise<{ viewer: Viewer['kind']; stageKey: string | null }> {
    const pending = await this.approvals.myPendingStep(task.id);
    if (pending) return { viewer: 'approver', stageKey: pending.stageKey };
    if (task.openedBy === currentDbContext().userId && (caseState === 'draft' || caseState === 'returned')) return { viewer: 'requester', stageKey: null };
    return { viewer: 'reader', stageKey: null };
  }

  private async caseRow(taskId: string, lock = false) {
    const { rows } = await currentTx().query<{ form_data: Record<string, unknown>; case_state: string; service_version_id: string; opened_by: string }>(
      `SELECT c.form_data, c.case_state, c.service_version_id, t.opened_by
         FROM app.workflow_case c JOIN app.task t ON t.tenant_id = c.tenant_id AND t.id = c.id
        WHERE c.tenant_id = $1 AND c.id = $2 ${lock ? 'FOR UPDATE OF c' : ''}`,
      [currentDbContext().tenantId, taskId],
    );
    if (!rows[0]) throw notFound('Request');
    return rows[0];
  }

  private async formOf(taskId: string, lock = false): Promise<{ form: FormSchema; row: Awaited<ReturnType<CaseWorkflowService['caseRow']>> }> {
    const row = await this.caseRow(taskId, lock);
    const svc = await this.catalog.getVersion(row.service_version_id);
    return { form: svc.form, row };
  }

  private async stages(taskId: string): Promise<CaseStageView[]> {
    const { rows } = await currentTx().query(
      `SELECT step_id, stage_key, stage_name, round, assignees, opened_at, decision, decided_by, on_behalf_of, comment, decided_at
         FROM app.case_task WHERE tenant_id = $1 AND case_id = $2 ORDER BY opened_at, id`,
      [currentDbContext().tenantId, taskId],
    );
    const timers = this.sla ? await this.sla.timersFor(taskId) : [];
    return rows.map((r) => {
      const timer = timers.find((t) => t.scope === 'stage' && t.stageRef === r.step_id);
      return {
        stepId: r.step_id,
        stageKey: r.stage_key,
        stageName: r.stage_name,
        round: r.round,
        assignees: r.assignees,
        openedAt: r.opened_at.toISOString(),
        decision: r.decision,
        decidedBy: r.decided_by,
        onBehalfOf: r.on_behalf_of,
        comment: r.comment,
        decidedAt: r.decided_at?.toISOString() ?? null,
        dueAt: timer?.dueAt ?? null,
        breached: timer?.breached ?? false,
      };
    });
  }

  private async fulfilment(taskId: string, serviceVersionId: string): Promise<FulfilmentView[]> {
    const { rows } = await currentTx().query(
      `SELECT t.id, t.number, t.state, t.assignment_group_id, t.closed_at, f.item_key, f.instructions, f.outcome, f.note, f.completed_by, t.short_description
         FROM app.case_fulfilment f JOIN app.task t ON t.tenant_id = f.tenant_id AND t.id = f.id
        WHERE f.tenant_id = $1 AND f.case_id = $2 ORDER BY t.created_at, t.id`,
      [currentDbContext().tenantId, taskId],
    );
    if (!rows.length) return [];
    const items = parseCaseSettings((await this.catalog.getVersion(serviceVersionId)).typeSettings).fulfilment;
    return rows.map((r) => {
      const item = items.find((i) => i.key === r.item_key);
      return {
        taskId: r.id,
        number: r.number,
        itemKey: r.item_key,
        title: item?.title ?? { en: r.short_description },
        instructions: item?.instructions ?? (r.instructions ? { en: r.instructions } : null),
        assignmentGroupId: r.assignment_group_id,
        state: r.state,
        outcome: r.outcome,
        note: r.note,
        completedBy: r.completed_by,
        closedAt: r.closed_at?.toISOString() ?? null,
      };
    });
  }
}
