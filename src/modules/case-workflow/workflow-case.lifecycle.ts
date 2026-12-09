import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ApprovalService } from '../../platform/approval/public-api';
import { CatalogService } from '../../platform/catalog/public-api';
import { DelegationService } from '../../platform/delegation/public-api';
import type { DomainEvent } from '../../platform/shared/events/domain-event';
import { SubscriptionRegistry } from '../../platform/shared/events/subscription-registry';
import { absenceFor, fulfilmentFor, parseCaseSettings } from './case-workflow.settings';
import { CASE_FULFILMENT, CASE_STATES, type CaseState, WORKFLOW_CASE } from './constants';

export const CASE_LIFECYCLE_CONSUMER = 'case_workflow.lifecycle';

const STEP_OUTCOME: Record<string, string> = { approved: 'approved', rejected: 'rejected', returned: 'returned', cancelled: 'cancelled' };

/**
 * The request lifecycle of Case Workflow (brief section 6), driven by versioned events:
 *  approval.started       frozen copy of the resolved stages (approval_snapshot); awaiting approval
 *  approval.step_opened   current stage, and a case_task row for the stage occurrence
 *  approval.reassigned /
 *  approval.escalated     the stage's assignees grow
 *  approval.step_closed   the case_task row records the decision, who made it and the comment
 *  approval.returned      returned to the requester (SLA pause is the SLA engine's, per workflow)
 *  approval.resubmitted   awaiting approval again
 *  approval.completed     approved: fulfilment tasks (or closure); rejected: closed; cancelled: cancelled
 *  task.state_changed     a request without approval is submitted (fulfilment or closure);
 *                         a fulfilment task ends (the request closes when all have ended)
 * Events of other task types touch no Case Workflow row and are ignored.
 * Runs with concurrency 1 so a task's events are applied in order.
 */
@Injectable()
export class WorkflowCaseLifecycle implements OnModuleInit {
  constructor(
    private readonly registry: SubscriptionRegistry,
    private readonly approvals: ApprovalService,
    private readonly catalog: CatalogService,
    private readonly delegations: DelegationService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      consumer: CASE_LIFECYCLE_CONSUMER,
      eventTypes: [
        'approval.started.v1',
        'approval.step_opened.v1',
        'approval.step_closed.v1',
        'approval.reassigned.v1',
        'approval.escalated.v1',
        'approval.returned.v1',
        'approval.resubmitted.v1',
        'approval.completed.v1',
        'task.state_changed.v1',
      ],
      concurrency: 1,
      handler: (event, tx) => this.apply(event, tx),
    });
  }

  async apply(event: DomainEvent, tx: PoolClient): Promise<void> {
    const p = event.payload as Record<string, unknown>;
    const taskId = String(p.task_id ?? event.aggregateId);
    const key = [event.tenantId, taskId];
    if (event.type === 'task.state_changed.v1') return this.onTaskState(tx, event.tenantId, taskId, p);
    // Approval events: only for workflow_case rows.
    const c = await tx.query<{ case_state: string }>(`SELECT case_state FROM app.workflow_case WHERE tenant_id = $1 AND id = $2`, key);
    if (!c.rows[0]) return;
    switch (event.type) {
      case 'approval.started.v1': {
        const a = await this.approvals.forTask(taskId);
        if (!a) return;
        await tx.query(
          `UPDATE app.workflow_case SET approval_snapshot = $3 WHERE tenant_id = $1 AND id = $2 AND approval_snapshot IS NULL`,
          [...key, JSON.stringify({ instanceId: a.instance.id, stages: a.instance.stages })],
        );
        await this.setState(tx, event.tenantId, taskId, 'awaiting_approval');
        return;
      }
      case 'approval.step_opened.v1': {
        await tx.query(`UPDATE app.workflow_case SET current_stage = $3 WHERE tenant_id = $1 AND id = $2 AND outcome IS NULL`, [...key, String(p.stage_key)]);
        const a = await this.approvals.forTask(taskId);
        const stage = a?.instance.stages.find((s) => s.key === p.stage_key);
        await tx.query(
          `INSERT INTO app.case_task (tenant_id, case_id, step_id, stage_key, stage_name, round, assignees, opened_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (tenant_id, step_id) DO NOTHING`,
          [...key, p.step_id, p.stage_key, stage?.name ?? String(p.stage_key), Number(p.round ?? 1), (p.approvers as string[]) ?? [], event.occurredAt],
        );
        return;
      }
      case 'approval.reassigned.v1':
      case 'approval.escalated.v1':
        await tx.query(
          `UPDATE app.case_task SET assignees = ARRAY(SELECT DISTINCT unnest(assignees || $3::uuid[]))
            WHERE tenant_id = $1 AND step_id = $2`,
          [event.tenantId, p.step_id, (p.approvers as string[]) ?? []],
        );
        return;
      case 'approval.step_closed.v1': {
        const a = await this.approvals.forTask(taskId);
        const decisionWord = { approved: 'approve', rejected: 'reject', returned: 'return' }[String(p.outcome)];
        const d = a?.decisions.filter((x) => x.step_id === p.step_id && x.decision === decisionWord).at(-1);
        await tx.query(
          `UPDATE app.case_task SET decision = $3, decided_by = $4, on_behalf_of = $5, comment = $6, decided_at = $7
            WHERE tenant_id = $1 AND step_id = $2 AND decision IS NULL`,
          [event.tenantId, p.step_id, STEP_OUTCOME[String(p.outcome)] ?? 'cancelled', d?.actor_id ?? null, d?.on_behalf_of ?? null, d?.comment ?? '', d?.decided_at ?? event.occurredAt],
        );
        return;
      }
      case 'approval.returned.v1':
        await this.setState(tx, event.tenantId, taskId, 'returned');
        return;
      case 'approval.resubmitted.v1':
        await this.setState(tx, event.tenantId, taskId, 'awaiting_approval');
        return;
      case 'approval.completed.v1': {
        const outcome = String(p.outcome);
        const { rowCount } = await tx.query(
          `UPDATE app.workflow_case SET outcome = $3, current_stage = NULL WHERE tenant_id = $1 AND id = $2 AND outcome IS NULL`,
          [...key, outcome],
        );
        if (!rowCount) return;
        if (outcome === 'approved') return this.fulfil(tx, event.tenantId, taskId);
        if (outcome === 'rejected') return this.setState(tx, event.tenantId, taskId, 'closed');
        // cancelled: BaseTask already set the task to cancelled.
        await tx.query(`UPDATE app.workflow_case SET case_state = 'cancelled' WHERE tenant_id = $1 AND id = $2`, key);
        return;
      }
    }
  }

  private async onTaskState(tx: PoolClient, tenantId: string, taskId: string, p: Record<string, unknown>): Promise<void> {
    const to = String(p.to_state);
    if (p.sys_class_name === WORKFLOW_CASE) {
      if (to === 'cancelled') {
        await tx.query(`UPDATE app.workflow_case SET case_state = 'cancelled' WHERE tenant_id = $1 AND id = $2 AND case_state <> 'cancelled'`, [tenantId, taskId]);
        return;
      }
      // Submitted without an approval flow: approved by definition.
      if (p.from_state === 'draft') {
        const { rows } = await tx.query<{ workflow_version_id: string | null }>(
          `UPDATE app.workflow_case SET outcome = 'approved' WHERE tenant_id = $1 AND id = $2 AND workflow_version_id IS NULL AND outcome IS NULL
           RETURNING workflow_version_id`,
          [tenantId, taskId],
        );
        if (rows[0]) await this.fulfil(tx, tenantId, taskId);
      }
      return;
    }
    if (p.sys_class_name === CASE_FULFILMENT && (to === 'closed' || to === 'cancelled') && typeof p.parent_id === 'string') {
      // Lock the parent so two fulfilment tasks ending together cannot both miss the last one.
      await tx.query(`SELECT 1 FROM app.workflow_case WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, p.parent_id]);
      const open = await tx.query(
        `SELECT 1 FROM app.case_fulfilment f JOIN app.task t ON t.tenant_id = f.tenant_id AND t.id = f.id
          WHERE f.tenant_id = $1 AND f.case_id = $2 AND t.closed_at IS NULL LIMIT 1`,
        [tenantId, p.parent_id],
      );
      if (!open.rowCount) await this.setState(tx, tenantId, p.parent_id, 'closed', 'fulfilment');
    }
  }

  /**
   * Approved: for an absence service, delegate the requester's approvals for its dates;
   * then create the service's fulfilment tasks whose condition holds, or close when there are none.
   */
  private async fulfil(tx: PoolClient, tenantId: string, taskId: string): Promise<void> {
    const { rows } = await tx.query<{ service_version_id: string; form_data: Record<string, unknown>; company_id: string; opened_by: string; priority: number }>(
      `SELECT c.service_version_id, c.form_data, t.company_id, t.opened_by, t.priority
         FROM app.workflow_case c JOIN app.task t ON t.tenant_id = c.tenant_id AND t.id = c.id
        WHERE c.tenant_id = $1 AND c.id = $2`,
      [tenantId, taskId],
    );
    const c = rows[0];
    if (!c) return;
    const svc = await this.catalog.getVersion(c.service_version_id);
    const settings = parseCaseSettings(svc.typeSettings);
    const absence = absenceFor(settings, c.form_data);
    if (absence) {
      await this.delegations.createForAbsence(tx, tenantId, {
        taskId,
        requesterId: c.opened_by,
        delegateId: absence.delegateId,
        from: absence.from,
        to: absence.to,
        reason: svc.name,
      });
    }
    const items = fulfilmentFor(settings, c.form_data);
    if (items.length === 0) return this.setState(tx, tenantId, taskId, 'closed');
    for (const f of items) {
      const exists = await tx.query(`SELECT 1 FROM app.case_fulfilment WHERE tenant_id = $1 AND case_id = $2 AND item_key = $3`, [tenantId, taskId, f.key]);
      if (exists.rowCount) continue;
      const t = await tx.query<{ id: string }>(
        `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, priority, short_description, parent_id, assignment_group_id)
         VALUES ($1, $2, $3, $4, 'open', $5, $6, $7, $8) RETURNING id`,
        [tenantId, c.company_id, CASE_FULFILMENT, c.opened_by, c.priority, f.title.en.slice(0, 160), taskId, f.assignToGroupId],
      );
      await tx.query(
        `INSERT INTO app.case_fulfilment (tenant_id, id, case_id, item_key, instructions) VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, t.rows[0]!.id, taskId, f.key, f.instructions?.en ?? ''],
      );
    }
    await this.setState(tx, tenantId, taskId, 'fulfilment');
  }

  /** Moves the case to one of its own states and the task to the mapped shared state. */
  private async setState(tx: PoolClient, tenantId: string, taskId: string, state: CaseState, onlyFrom?: CaseState): Promise<void> {
    const { rowCount } = await tx.query(
      `UPDATE app.workflow_case SET case_state = $3 WHERE tenant_id = $1 AND id = $2 AND case_state NOT IN ('closed', 'cancelled')
          AND ($4::text IS NULL OR case_state = $4)`,
      [tenantId, taskId, state, onlyFrom ?? null],
    );
    if (!rowCount) return;
    await tx.query(
      `UPDATE app.task SET state = $3 WHERE tenant_id = $1 AND id = $2 AND closed_at IS NULL AND state <> 'draft' AND state <> $3`,
      [tenantId, taskId, CASE_STATES[state]],
    );
  }
}
