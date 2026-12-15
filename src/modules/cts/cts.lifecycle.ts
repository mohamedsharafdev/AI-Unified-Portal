import { randomBytes } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ApprovalService } from '../../platform/approval/public-api';
import type { DomainEvent } from '../../platform/shared/events/domain-event';
import { SubscriptionRegistry } from '../../platform/shared/events/subscription-registry';
import { CTS_CORRESPONDENCE, CTS_DELIVERY, CTS_STATES, type CtsState } from './constants';
import { oneSignatureEach } from './cts-signatures';

export const CTS_LIFECYCLE_CONSUMER = 'cts.lifecycle';

/**
 * The life of a memo, driven by versioned events:
 *  approval.started       awaiting approval
 *  approval.step_closed   approved: the first approval gives the official reference (SHORT/YEAR/COUNTER)
 *  approval.returned      returned to the author (who edits in Word and resubmits)
 *  approval.resubmitted   awaiting approval again
 *  approval.completed     approved: the reference if not yet given, "sent", and one
 *                         delivery task per internal recipient; rejected: closed; cancelled: cancelled
 *  task.state_changed     a memo sent without an approval flow is sent at once; when the last
 *                         delivery task ends, the memo closes
 * Events of other task types touch no CTS row and are ignored. Runs with concurrency 1 so a
 * letter's events are applied in order; every step is idempotent (a redelivered event does nothing).
 */
/** A memo copy takes the deadline set for its priority when it was sent for action and the author gave no due date. */
export async function deliveryTakesPriorityDeadline(tx: PoolClient, tenantId: string, taskId: string): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM app.cts_delivery d JOIN app.cts_correspondence c ON c.tenant_id = d.tenant_id AND c.id = d.correspondence_id
      WHERE d.tenant_id = $1 AND d.id = $2 AND d.purpose = 'action' AND c.due_at IS NULL`,
    [tenantId, taskId],
  );
  return rows.length > 0;
}

@Injectable()
export class CtsLifecycle implements OnModuleInit {
  constructor(
    private readonly registry: SubscriptionRegistry,
    private readonly approvals: ApprovalService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      consumer: CTS_LIFECYCLE_CONSUMER,
      eventTypes: [
        'approval.started.v1',
        'approval.step_closed.v1',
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
    const tenantId = event.tenantId;
    const taskId = String(p.task_id ?? event.aggregateId);
    if (event.type === 'task.state_changed.v1') return this.onTaskState(tx, tenantId, taskId, p);
    const c = await tx.query(`SELECT 1 FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2`, [tenantId, taskId]);
    if (!c.rowCount) return;
    switch (event.type) {
      case 'approval.started.v1':
      case 'approval.resubmitted.v1':
        return this.setState(tx, tenantId, taskId, 'awaiting_approval');
      case 'approval.returned.v1':
        return this.setState(tx, tenantId, taskId, 'returned');
      case 'approval.step_closed.v1':
        // The first approval (signature) gives the memo its official reference; later ones keep it.
        if (p.outcome === 'approved') {
          await tx.query(`SELECT app.cts_assign_reference($1, $2)`, [tenantId, taskId]);
          await this.signedVersion(tx, tenantId, taskId);
        }
        return;
      case 'approval.completed.v1': {
        const outcome = String(p.outcome);
        if (outcome === 'approved') return this.send(tx, tenantId, taskId);
        if (outcome === 'rejected') return this.setState(tx, tenantId, taskId, 'closed');
        return this.setState(tx, tenantId, taskId, 'cancelled');
      }
    }
  }

  /**
   * After each approval, a new version of the memo: its text as it stands, with the approvals table
   * frozen as it is now (the first approver alone, then the first two...). Shown as a PDF.
   */
  private async signedVersion(tx: PoolClient, tenantId: string, taskId: string): Promise<void> {
    const a = await this.approvals.forTask(taskId);
    const approved = oneSignatureEach((a?.decisions ?? []).filter((d) => d.decision === 'approve'));
    const last = approved.at(-1);
    if (!last) return;
    // A memo still on its template (never written in Word) has no file to version yet.
    await tx.query(
      `INSERT INTO app.cts_file_version (tenant_id, correspondence_id, version_no, source, file_name, sha256, size_bytes, data, created_by, approvals)
       SELECT v.tenant_id, v.correspondence_id, v.version_no + 1, 'approval', v.file_name, v.sha256, v.size_bytes, v.data, $3, $4::jsonb
         FROM app.cts_file_version v
        WHERE v.tenant_id = $1 AND v.correspondence_id = $2
        ORDER BY v.version_no DESC LIMIT 1`,
      [tenantId, taskId, last.actor_id, JSON.stringify(approved.map((d) => ({ userId: d.actor_id, decidedAt: d.decided_at })))],
    );
  }

  private async onTaskState(tx: PoolClient, tenantId: string, taskId: string, p: Record<string, unknown>): Promise<void> {
    const to = String(p.to_state);
    if (p.sys_class_name === CTS_CORRESPONDENCE) {
      if (to === 'cancelled') return this.setState(tx, tenantId, taskId, 'cancelled');
      if (p.from_state !== 'draft') return;
      // Submitted: with an approval flow the approval events move it on; without one it is sent now.
      if (await this.approvals.forTask(taskId)) return this.setState(tx, tenantId, taskId, 'awaiting_approval', 'draft');
      return this.send(tx, tenantId, taskId);
    }
    if (p.sys_class_name === CTS_DELIVERY && (to === 'closed' || to === 'cancelled') && typeof p.parent_id === 'string') {
      // Lock the letter so two deliveries ending together cannot both miss the last one.
      await tx.query(`SELECT 1 FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, p.parent_id]);
      const open = await tx.query(
        `SELECT 1 FROM app.cts_delivery d JOIN app.task t ON t.tenant_id = d.tenant_id AND t.id = d.id
          WHERE d.tenant_id = $1 AND d.correspondence_id = $2 AND t.closed_at IS NULL
         UNION ALL
         -- Outgoing: a party still waiting for its copy keeps the memo open.
         SELECT 1 FROM app.cts_recipient r
          WHERE r.tenant_id = $1 AND r.correspondence_id = $2 AND r.party_id IS NOT NULL AND r.dispatched_at IS NULL LIMIT 1`,
        [tenantId, p.parent_id],
      );
      if (!open.rowCount) await this.setState(tx, tenantId, p.parent_id, 'closed', 'sent');
    }
  }

  /**
   * Approved (or no approval needed): the official reference, then a delivery task for each
   * internal recipient: a person directly, a department to its head (or the nearest head above).
   * One task per person: a person who is both To and CC gets one task "for action".
   */
  private async send(tx: PoolClient, tenantId: string, taskId: string): Promise<void> {
    const { rows } = await tx.query<{
      cts_state: string;
      company_id: string;
      opened_by: string;
      priority: number;
      short_description: string;
    }>(
      `SELECT c.cts_state, t.company_id, t.opened_by, t.priority, t.short_description
         FROM app.cts_correspondence c JOIN app.task t ON t.tenant_id = c.tenant_id AND t.id = c.id
        WHERE c.tenant_id = $1 AND c.id = $2 FOR UPDATE OF c`,
      [tenantId, taskId],
    );
    const letter = rows[0];
    if (!letter || letter.cts_state === 'sent' || letter.cts_state === 'closed' || letter.cts_state === 'cancelled') return;
    await tx.query(`SELECT app.cts_assign_reference($1, $2)`, [tenantId, taskId]);
    // The approvals printed on the memo, frozen as sent (recipients cannot read the approval itself).
    const a = await this.approvals.forTask(taskId);
    // One signature per person: whoever approved twice (after a return, or at two stages) is printed once.
    const approved = oneSignatureEach((a?.decisions ?? []).filter((d) => d.decision === 'approve')).map((d) => ({
      userId: d.actor_id,
      decidedAt: d.decided_at,
    }));
    await tx.query(
      `UPDATE app.cts_correspondence SET approvals = $3, sent_at = now(), verify_code = coalesce(verify_code, $4) WHERE tenant_id = $1 AND id = $2`,
      [tenantId, taskId, JSON.stringify(approved), randomBytes(16).toString('base64url')],
    );

    // Transferred for signature or review: only the people it went to have it, not the addressees yet.
    const purpose = await tx.query<{ p: string | null }>(
      `SELECT form_data #>> '{transfer,purpose}' AS p FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2`,
      [tenantId, taskId],
    );
    const peopleOnly = ['signature', 'review'].includes(purpose.rows[0]?.p ?? '');
    const recipients = await tx.query<{
      id: string;
      kind: string;
      target: string | null;
    }>(
      `SELECT r.id, r.kind,
              coalesce(r.user_id, (
                WITH RECURSIVE up AS (
                  SELECT o.id, o.parent_id, o.head_user_id, 1 AS depth FROM app.org_unit o WHERE o.tenant_id = r.tenant_id AND o.id = r.unit_id
                  UNION ALL
                  SELECT o.id, o.parent_id, o.head_user_id, up.depth + 1 FROM app.org_unit o JOIN up ON o.tenant_id = r.tenant_id AND o.id = up.parent_id
                   WHERE up.depth < 50)
                SELECT up.head_user_id FROM up JOIN app.app_user h ON h.tenant_id = r.tenant_id AND h.id = up.head_user_id AND h.active
                 ORDER BY up.depth LIMIT 1)) AS target
         FROM app.cts_recipient r
        WHERE r.tenant_id = $1 AND r.correspondence_id = $2 AND r.party_id IS NULL AND r.delivery_id IS NULL AND (NOT $3 OR r.user_id IS NOT NULL)
        ORDER BY CASE r.kind WHEN 'cc' THEN 1 ELSE 0 END, r.id`,
      [tenantId, taskId, peopleOnly],
    );
    const byPerson = new Map<string, string>();
    const existing = await tx.query<{ id: string; assigned_to: string }>(
      `SELECT d.id, t.assigned_to FROM app.cts_delivery d JOIN app.task t ON t.tenant_id = d.tenant_id AND t.id = d.id
        WHERE d.tenant_id = $1 AND d.correspondence_id = $2 AND t.assigned_to IS NOT NULL`,
      [tenantId, taskId],
    );
    for (const e of existing.rows) byPerson.set(e.assigned_to, e.id);
    for (const r of recipients.rows) {
      // A department with no head anywhere above it: no one to deliver to (shown in tracking).
      if (!r.target) continue;
      let deliveryId = byPerson.get(r.target);
      if (!deliveryId) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, priority, short_description, parent_id, assigned_to)
           VALUES ($1, $2, $3, $4, 'open', $5, $6, $7, $8) RETURNING id`,
          [tenantId, letter.company_id, CTS_DELIVERY, letter.opened_by, letter.priority, letter.short_description, taskId, r.target],
        );
        deliveryId = t.rows[0]!.id;
        await tx.query(`INSERT INTO app.cts_delivery (tenant_id, id, correspondence_id, purpose) VALUES ($1, $2, $3, $4)`, [
          tenantId,
          deliveryId,
          taskId,
          r.kind === 'cc' ? 'info' : 'action',
        ]);
        byPerson.set(r.target, deliveryId);
      }
      await tx.query(`UPDATE app.cts_recipient SET delivery_id = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, r.id, deliveryId]);
    }
    await this.setState(tx, tenantId, taskId, 'sent');
  }

  /** Moves the letter to one of its own states and the task to the mapped shared state. */
  private async setState(tx: PoolClient, tenantId: string, taskId: string, state: CtsState, onlyFrom?: CtsState): Promise<void> {
    const { rowCount } = await tx.query(
      `UPDATE app.cts_correspondence SET cts_state = $3 WHERE tenant_id = $1 AND id = $2 AND cts_state NOT IN ('closed', 'cancelled')
          AND cts_state <> $3 AND ($4::text IS NULL OR cts_state = $4)`,
      [tenantId, taskId, state, onlyFrom ?? null],
    );
    if (!rowCount) return;
    await tx.query(`UPDATE app.task SET state = $3 WHERE tenant_id = $1 AND id = $2 AND closed_at IS NULL AND state <> 'draft' AND state <> $3`, [
      tenantId,
      taskId,
      CTS_STATES[state],
    ]);
  }
}
