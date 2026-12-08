import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ApprovalService } from '../../platform/approval/public-api';
import type { DomainEvent } from '../../platform/shared/events/domain-event';
import { SubscriptionRegistry } from '../../platform/shared/events/subscription-registry';

export const CASE_LIFECYCLE_CONSUMER = 'case_workflow.lifecycle';

/**
 * Follows the approval engine's events for workflow_case requests:
 *  - approval.started     keeps a frozen copy of the resolved stages (approval_snapshot)
 *  - approval.step_opened records the open stage (current_stage)
 *  - approval.completed   records the outcome; approved or rejected closes the request
 *                         (a cancelled approval comes from the requester cancelling, and
 *                         BaseTask has already set the task to cancelled)
 * Events of other task types touch no workflow_case row and are ignored.
 * Runs with concurrency 1 so a task's events are applied in order.
 */
@Injectable()
export class WorkflowCaseLifecycle implements OnModuleInit {
  constructor(
    private readonly registry: SubscriptionRegistry,
    private readonly approvals: ApprovalService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      consumer: CASE_LIFECYCLE_CONSUMER,
      eventTypes: ['approval.started.v1', 'approval.step_opened.v1', 'approval.completed.v1'],
      concurrency: 1,
      handler: (event, tx) => this.apply(event, tx),
    });
  }

  async apply(event: DomainEvent, tx: PoolClient): Promise<void> {
    const taskId = String(event.payload.task_id ?? event.aggregateId);
    const key = [event.tenantId, taskId];
    switch (event.type) {
      case 'approval.started.v1': {
        const a = await this.approvals.forTask(taskId);
        if (!a) return;
        await tx.query(
          `UPDATE app.workflow_case SET approval_snapshot = $3
            WHERE tenant_id = $1 AND id = $2 AND approval_snapshot IS NULL`,
          [...key, JSON.stringify({ instanceId: a.instance.id, stages: a.instance.stages })],
        );
        return;
      }
      case 'approval.step_opened.v1':
        await tx.query(`UPDATE app.workflow_case SET current_stage = $3 WHERE tenant_id = $1 AND id = $2 AND outcome IS NULL`, [
          ...key,
          String(event.payload.stage_key),
        ]);
        return;
      case 'approval.completed.v1': {
        const outcome = String(event.payload.outcome);
        const { rowCount } = await tx.query(
          `UPDATE app.workflow_case SET outcome = $3, current_stage = NULL WHERE tenant_id = $1 AND id = $2 AND outcome IS NULL`,
          [...key, outcome],
        );
        if (!rowCount || (outcome !== 'approved' && outcome !== 'rejected')) return;
        await tx.query(
          `UPDATE app.task SET state = 'closed' WHERE tenant_id = $1 AND id = $2 AND closed_at IS NULL AND state <> 'draft'`,
          key,
        );
        return;
      }
    }
  }
}
