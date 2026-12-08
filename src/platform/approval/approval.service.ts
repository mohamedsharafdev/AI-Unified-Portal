import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { emitEvent, isPgError } from '../shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../shared/errors/domain-error';
import { compileCached } from '../shared/expression/expression';
import { type ApprovalSnapshot, type ApproverRule, type SnapshotStage, validateSpec } from './approval-spec';

export type Decision = 'approve' | 'reject' | 'return' | 'reassign' | 'comment';

export interface StartApprovalInput {
  taskId: string;
  definitionVersionId: string;
  requesterId: string;
  /** Request data the conditions and field_user approvers read (form data and builtins). */
  context: Record<string, unknown>;
}

export interface DecideInput {
  taskId: string;
  stepId: string;
  decision: Decision;
  comment?: string;
  reassignTo?: string;
}

interface InstanceRow {
  id: string;
  tenant_id: string;
  task_id: string;
  requester_id: string;
  state: 'running' | 'returned' | 'approved' | 'rejected' | 'cancelled';
  current_stage: number;
  round: number;
  approval_snapshot: ApprovalSnapshot;
  version: number;
}

interface StepRow {
  id: string;
  stage_index: number;
  stage_key: string;
  round: number;
  rule: 'any' | 'all';
  state: string;
}

export interface InboxItem {
  stepId: string;
  taskId: string;
  number: string | null;
  shortDescription: string;
  sysClassName: string;
  stageKey: string;
  /** Stage name from the frozen snapshot of the request's approval. */
  stageName: string;
  openedAt: string;
  onBehalfOf: string | null;
}

/**
 * Approval engine. Works on task_id only and never reads type tables.
 * Definitions are versioned; an instance pins its version and freezes the
 * resolved approvers at submit (approval_snapshot). All writes happen in the
 * caller's transaction; integrity rules (separation of duties, approver
 * membership, delegation validity) are re-checked by database triggers.
 */
@Injectable()
export class ApprovalService {
  // ---------------------------------------------------------------- definitions

  async createDefinitionVersion(code: string, name: string, spec: unknown): Promise<{ definitionId: string; versionId: string; versionNo: number }> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    const check = validateSpec(spec);
    if (!check.spec) throw invalid('approval_spec_invalid', 'Approval definition is not valid', check.issues);
    const def = await tx.query<{ id: string }>(
      `INSERT INTO app.approval_definition (tenant_id, code, name) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
      [tenantId, code, name],
    );
    const definitionId = def.rows[0]!.id;
    const v = await tx.query<{ id: string; version_no: number }>(
      `INSERT INTO app.approval_definition_version (tenant_id, definition_id, version_no, spec, created_by)
       SELECT $1, $2, coalesce(max(version_no), 0) + 1, $3, $4 FROM app.approval_definition_version
        WHERE tenant_id = $1 AND definition_id = $2
       RETURNING id, version_no`,
      [tenantId, definitionId, JSON.stringify(check.spec), userId],
    );
    return { definitionId, versionId: v.rows[0]!.id, versionNo: v.rows[0]!.version_no };
  }

  /** Maker-checker: the database refuses a publisher who created the version. */
  async publishDefinitionVersion(versionId: string): Promise<void> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    try {
      const r = await tx.query(
        `UPDATE app.approval_definition_version SET status = 'published', published_at = now(), published_by = $3
          WHERE tenant_id = $1 AND id = $2 AND status = 'draft'`,
        [tenantId, versionId, userId],
      );
      if (r.rowCount === 0) throw notFound('Draft approval definition version');
    } catch (e) {
      if (isPgError(e, '23514', 'approval_definition_version_maker_checker_ck')) {
        throw forbidden('maker_checker', 'The author of a definition cannot publish it');
      }
      throw e;
    }
  }

  // ---------------------------------------------------------------- execution

  /** Status of a definition version (draft, published, retired), or null when it does not exist. For catalog checks. */
  async definitionVersionStatus(versionId: string): Promise<string | null> {
    const { rows } = await currentTx().query<{ status: string }>(
      `SELECT status FROM app.approval_definition_version WHERE tenant_id = $1 AND id = $2`,
      [this.ctx().tenantId, versionId],
    );
    return rows[0]?.status ?? null;
  }

  async start(input: StartApprovalInput): Promise<{ instanceId: string; stepId: string }> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    const def = await tx.query<{ spec: unknown; status: string }>(
      `SELECT spec, status FROM app.approval_definition_version WHERE tenant_id = $1 AND id = $2`,
      [tenantId, input.definitionVersionId],
    );
    const row = def.rows[0];
    if (!row) throw notFound('Approval definition version');
    if (row.status !== 'published') throw invalid('approval_definition_not_published', 'Only published definitions can start approvals');
    const check = validateSpec(row.spec);
    if (!check.spec) throw invalid('approval_spec_invalid', 'Stored approval definition is not valid', check.issues);

    const requester = await tx.query<{ manager_id: string | null }>(
      `SELECT manager_id FROM app.app_user WHERE tenant_id = $1 AND id = $2 AND active`,
      [tenantId, input.requesterId],
    );
    if (!requester.rows[0]) throw invalid('requester_inactive', 'Requester is not an active user');

    const evalContext = { ...input.context, requester: { id: input.requesterId, ...(input.context.requester as object | undefined) } };
    const stages: SnapshotStage[] = [];
    const skipped: string[] = [];
    for (const s of check.spec.stages) {
      if (s.condition && !compileCached(s.condition).test(evalContext)) {
        skipped.push(s.key);
        continue;
      }
      const resolve = (rules: ApproverRule[]) =>
        this.resolveApprovers(tx, tenantId, rules, input.requesterId, requester.rows[0]!.manager_id, evalContext);
      const approvers = await resolve(s.approvers);
      if (approvers.length === 0) {
        throw invalid('approval_no_approvers', `Stage '${s.key}' has no eligible approvers (the requester cannot approve their own request)`);
      }
      stages.push({
        index: stages.length,
        key: s.key,
        name: s.name,
        rule: s.rule,
        approvers,
        escalationApprovers: s.escalation ? await resolve(s.escalation.approvers) : [],
        commentRequired: s.commentRequired,
        onReturn: s.onReturn,
        pauseSlaOnReturn: s.pauseSlaOnReturn,
        slaMinutes: s.slaMinutes ?? null,
      });
    }
    if (stages.length === 0) throw invalid('approval_no_stages', 'No stage applies to this request');
    const snapshot: ApprovalSnapshot = { stages, skipped };

    let instanceId: string;
    try {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO app.approval_instance (tenant_id, task_id, definition_version_id, requester_id, context, approval_snapshot)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [tenantId, input.taskId, input.definitionVersionId, input.requesterId, JSON.stringify(input.context), JSON.stringify(snapshot)],
      );
      instanceId = ins.rows[0]!.id;
    } catch (e) {
      if (isPgError(e, '23505', 'approval_instance_task_uk')) throw conflict('approval_exists', 'This task already has an approval');
      throw e;
    }
    await emitEvent(tx, 'approval.started.v1', 'task', input.taskId, tenantId, {
      task_id: input.taskId,
      instance_id: instanceId,
      definition_version_id: input.definitionVersionId,
      stages: stages.map((s) => s.key),
      skipped,
    });
    const stepId = await this.openStep(tx, tenantId, input.taskId, instanceId, stages[0]!, 1);
    return { instanceId, stepId };
  }

  async decide(input: DecideInput): Promise<{ instanceState: string; nextStepId: string | null }> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    if (!userId) throw forbidden('no_user', 'A user is required to decide');
    const inst = await this.lockInstance(tx, tenantId, input.taskId);
    if (inst.state !== 'running') throw conflict('approval_not_running', `Approval is ${inst.state}`);
    const step = await this.openStepOf(tx, tenantId, inst.id);
    if (!step || step.id !== input.stepId) throw conflict('step_not_open', 'This step is no longer open');
    const stage = inst.approval_snapshot.stages[step.stage_index]!;
    const comment = (input.comment ?? '').trim();

    if (input.decision !== 'comment' && input.decision !== 'reassign') {
      if (stage.commentRequired[input.decision] && comment === '') {
        throw invalid('comment_required', `A comment is required to ${input.decision} at stage '${stage.key}'`);
      }
    }
    if (input.decision === 'comment' && comment === '') throw invalid('comment_required', 'Comment is empty');
    if (input.decision === 'reassign' && !input.reassignTo) throw invalid('reassign_target_required', 'reassignTo is required');

    const onBehalfOf = input.decision === 'comment' ? null : await this.actingFor(tx, tenantId, step.id, userId);
    await tx.query(
      `INSERT INTO app.approval_decision (tenant_id, instance_id, step_id, task_id, actor_id, on_behalf_of, decision, comment, reassigned_to)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [tenantId, inst.id, step.id, input.taskId, userId, onBehalfOf, input.decision, comment, input.reassignTo ?? null],
    );
    const approver = onBehalfOf ?? userId;

    switch (input.decision) {
      case 'comment':
        return { instanceState: inst.state, nextStepId: step.id };
      case 'reassign': {
        await tx.query(`UPDATE app.approval_step_approver SET pending = false WHERE tenant_id = $1 AND step_id = $2 AND user_id = $3`, [
          tenantId,
          step.id,
          approver,
        ]);
        await tx.query(
          `INSERT INTO app.approval_step_approver (tenant_id, step_id, user_id, task_id, source) VALUES ($1, $2, $3, $4, 'reassigned')
           ON CONFLICT (tenant_id, step_id, user_id) DO UPDATE SET pending = true`,
          [tenantId, step.id, input.reassignTo, input.taskId],
        );
        await emitEvent(tx, 'approval.reassigned.v1', 'task', input.taskId, tenantId, {
          task_id: input.taskId,
          step_id: step.id,
          from_user: approver,
          to_user: input.reassignTo,
          approvers: [input.reassignTo],
        });
        return { instanceState: inst.state, nextStepId: step.id };
      }
      case 'approve': {
        await tx.query(`UPDATE app.approval_step_approver SET pending = false WHERE tenant_id = $1 AND step_id = $2 AND user_id = $3`, [
          tenantId,
          step.id,
          approver,
        ]);
        if (step.rule === 'all') {
          const left = await tx.query(`SELECT 1 FROM app.approval_step_approver WHERE tenant_id = $1 AND step_id = $2 AND pending`, [
            tenantId,
            step.id,
          ]);
          if ((left.rowCount ?? 0) > 0) return { instanceState: 'running', nextStepId: step.id };
        }
        await this.closeStep(tx, tenantId, input.taskId, step, 'approved', inst);
        const next = inst.approval_snapshot.stages[step.stage_index + 1];
        if (next) {
          await tx.query(`UPDATE app.approval_instance SET current_stage = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, inst.id, next.index]);
          const nextStepId = await this.openStep(tx, tenantId, input.taskId, inst.id, next, inst.round);
          return { instanceState: 'running', nextStepId };
        }
        await this.complete(tx, tenantId, inst, 'approved');
        return { instanceState: 'approved', nextStepId: null };
      }
      case 'reject':
        await this.closeStep(tx, tenantId, input.taskId, step, 'rejected', inst);
        await this.complete(tx, tenantId, inst, 'rejected');
        return { instanceState: 'rejected', nextStepId: null };
      case 'return':
        await this.closeStep(tx, tenantId, input.taskId, step, 'returned', inst);
        await tx.query(`UPDATE app.approval_instance SET state = 'returned' WHERE tenant_id = $1 AND id = $2`, [tenantId, inst.id]);
        await emitEvent(tx, 'approval.returned.v1', 'task', input.taskId, tenantId, {
          task_id: input.taskId,
          instance_id: inst.id,
          step_id: step.id,
          stage_key: stage.key,
          requester_id: inst.requester_id,
          pause_sla: stage.pauseSlaOnReturn,
          on_return: stage.onReturn,
        });
        return { instanceState: 'returned', nextStepId: null };
      default:
        throw invalid('unknown_decision', 'Unknown decision');
    }
  }

  /** Requester resubmits after a return: restart from stage 1 or resume at the returning stage. */
  async resubmit(taskId: string, context?: Record<string, unknown>): Promise<{ stepId: string }> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    const inst = await this.lockInstance(tx, tenantId, taskId);
    if (inst.state !== 'returned') throw conflict('approval_not_returned', `Approval is ${inst.state}`);
    if (userId && userId !== inst.requester_id) throw forbidden('not_requester', 'Only the requester can resubmit');
    const returning = inst.approval_snapshot.stages[inst.current_stage]!;
    const target = returning.onReturn === 'resume' ? returning : inst.approval_snapshot.stages[0]!;
    const round = inst.round + 1;
    await tx.query(
      `UPDATE app.approval_instance SET state = 'running', round = $3, current_stage = $4,
              context = CASE WHEN $5::jsonb IS NULL THEN context ELSE $5::jsonb END
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, inst.id, round, target.index, context ? JSON.stringify(context) : null],
    );
    await emitEvent(tx, 'approval.resubmitted.v1', 'task', taskId, tenantId, {
      task_id: taskId,
      instance_id: inst.id,
      round,
      resume_stage: target.key,
      pause_sla: returning.pauseSlaOnReturn,
    });
    const stepId = await this.openStep(tx, tenantId, taskId, inst.id, target, round);
    return { stepId };
  }

  async cancel(taskId: string): Promise<void> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    const inst = await this.lockInstance(tx, tenantId, taskId);
    if (!['running', 'returned'].includes(inst.state)) throw conflict('approval_finished', `Approval is ${inst.state}`);
    if (userId && userId !== inst.requester_id) throw forbidden('not_requester', 'Only the requester can cancel');
    const step = await this.openStepOf(tx, tenantId, inst.id);
    if (step) await this.closeStep(tx, tenantId, taskId, step, 'cancelled', inst);
    await this.complete(tx, tenantId, inst, 'cancelled');
  }

  /**
   * Adds the stage's escalation approvers to an open step (called on stage SLA breach).
   * Returns false when the step is no longer open or the stage has no escalation.
   */
  async escalateStep(stepId: string): Promise<boolean> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    const s = await tx.query<{ task_id: string; instance_id: string; stage_index: number; state: string }>(
      `SELECT task_id, instance_id, stage_index, state FROM app.approval_step WHERE tenant_id = $1 AND id = $2`,
      [tenantId, stepId],
    );
    const step = s.rows[0];
    if (!step || step.state !== 'open') return false;
    const inst = await this.lockInstance(tx, tenantId, step.task_id);
    const stage = inst.approval_snapshot.stages[step.stage_index]!;
    const add = stage.escalationApprovers.filter((u) => u !== inst.requester_id);
    if (add.length === 0) return false;
    for (const u of add) {
      await tx.query(
        `INSERT INTO app.approval_step_approver (tenant_id, step_id, user_id, task_id, source) VALUES ($1, $2, $3, $4, 'escalation')
         ON CONFLICT (tenant_id, step_id, user_id) DO NOTHING`,
        [tenantId, stepId, u, step.task_id],
      );
    }
    await tx.query(`UPDATE app.approval_step SET escalated_at = now() WHERE tenant_id = $1 AND id = $2 AND escalated_at IS NULL`, [
      tenantId,
      stepId,
    ]);
    await emitEvent(tx, 'approval.escalated.v1', 'task', step.task_id, tenantId, {
      task_id: step.task_id,
      step_id: stepId,
      stage_key: stage.key,
      approvers: add,
    });
    return true;
  }

  // ---------------------------------------------------------------- queries

  /** Pending items for the current user and for anyone who delegated to them now. Keyset paged. */
  async inbox(limit = 50, after?: { openedAt: string; stepId: string }): Promise<InboxItem[]> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    const { rows } = await tx.query<{
      step_id: string;
      task_id: string;
      number: string | null;
      short_description: string;
      sys_class_name: string;
      stage_key: string;
      stage_name: string | null;
      opened_at: Date;
      user_id: string;
    }>(
      `WITH me AS (SELECT $2::uuid AS user_id UNION ALL SELECT unnest(app.delegators_of($1, $2, now())))
       SELECT DISTINCT ON (a.opened_at, a.step_id) a.step_id, a.task_id, t.number, t.short_description, t.sys_class_name,
              s.stage_key, a.opened_at, a.user_id,
              (SELECT st ->> 'name' FROM jsonb_array_elements(i.approval_snapshot -> 'stages') st
                WHERE st ->> 'key' = s.stage_key LIMIT 1) AS stage_name
         FROM app.approval_step_approver a
         JOIN me ON me.user_id = a.user_id
         JOIN app.approval_step s ON s.tenant_id = a.tenant_id AND s.id = a.step_id
         JOIN app.approval_instance i ON i.tenant_id = s.tenant_id AND i.id = s.instance_id
         JOIN app.task t ON t.tenant_id = a.tenant_id AND t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.tenant_id = $1 AND a.pending
          AND ($4::timestamptz IS NULL OR (a.opened_at, a.step_id) < ($4::timestamptz, $5::uuid))
        ORDER BY a.opened_at DESC, a.step_id DESC, (a.user_id = $2) DESC
        LIMIT $3`,
      [tenantId, userId, Math.min(Math.max(limit, 1), 200), after?.openedAt ?? null, after?.stepId ?? null],
    );
    return rows.map((r) => ({
      stepId: r.step_id,
      taskId: r.task_id,
      number: r.number,
      shortDescription: r.short_description,
      sysClassName: r.sys_class_name,
      stageKey: r.stage_key,
      stageName: r.stage_name ?? r.stage_key,
      openedAt: r.opened_at.toISOString(),
      onBehalfOf: r.user_id === userId ? null : r.user_id,
    }));
  }

  /** The open step of this task waiting for the current user (directly or as a delegate), or null. */
  async myPendingStep(taskId: string): Promise<{ stepId: string; stageKey: string; onBehalfOf: string | null } | null> {
    const { tenantId, userId } = this.ctx();
    if (!userId) return null;
    const { rows } = await currentTx().query<{ step_id: string; stage_key: string; user_id: string }>(
      `WITH me AS (SELECT $2::uuid AS user_id UNION ALL SELECT unnest(app.delegators_of($1, $2, now())))
       SELECT a.step_id, s.stage_key, a.user_id
         FROM app.approval_step_approver a
         JOIN me ON me.user_id = a.user_id
         JOIN app.approval_step s ON s.tenant_id = a.tenant_id AND s.id = a.step_id AND s.state = 'open'
        WHERE a.tenant_id = $1 AND a.task_id = $3 AND a.pending
        ORDER BY (a.user_id = $2) DESC
        LIMIT 1`,
      [tenantId, userId, taskId],
    );
    const r = rows[0];
    return r ? { stepId: r.step_id, stageKey: r.stage_key, onBehalfOf: r.user_id === userId ? null : r.user_id } : null;
  }

  /** Number of distinct steps waiting for the current user (directly or through an active delegation). */
  async inboxCount(): Promise<number> {
    const { tenantId, userId } = this.ctx();
    const { rows } = await currentTx().query<{ n: number }>(
      `WITH me AS (SELECT $2::uuid AS user_id UNION ALL SELECT unnest(app.delegators_of($1, $2, now())))
       SELECT count(DISTINCT a.step_id)::int AS n
         FROM app.approval_step_approver a
         JOIN me ON me.user_id = a.user_id
         JOIN app.task t ON t.tenant_id = a.tenant_id AND t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.tenant_id = $1 AND a.pending`,
      [tenantId, userId],
    );
    return rows[0]?.n ?? 0;
  }

  async forTask(taskId: string): Promise<{
    instance: Pick<InstanceRow, 'id' | 'state' | 'current_stage' | 'round'> & { stages: SnapshotStage[] };
    steps: (StepRow & { approvers: { user_id: string; pending: boolean; source: string }[] })[];
    decisions: { actor_id: string; on_behalf_of: string | null; decision: string; comment: string; decided_at: Date }[];
  } | null> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    const i = await tx.query<InstanceRow>(`SELECT * FROM app.approval_instance WHERE tenant_id = $1 AND task_id = $2`, [tenantId, taskId]);
    const inst = i.rows[0];
    if (!inst) return null;
    const steps = await tx.query<StepRow>(
      `SELECT id, stage_index, stage_key, round, rule, state FROM app.approval_step WHERE tenant_id = $1 AND instance_id = $2
        ORDER BY round, stage_index, opened_at`,
      [tenantId, inst.id],
    );
    const approvers = await tx.query<{ step_id: string; user_id: string; pending: boolean; source: string }>(
      `SELECT step_id, user_id, pending, source FROM app.approval_step_approver WHERE tenant_id = $1 AND task_id = $2`,
      [tenantId, taskId],
    );
    const decisions = await tx.query(
      `SELECT actor_id, on_behalf_of, decision, comment, decided_at FROM app.approval_decision
        WHERE tenant_id = $1 AND task_id = $2 ORDER BY decided_at, id`,
      [tenantId, taskId],
    );
    return {
      instance: { id: inst.id, state: inst.state, current_stage: inst.current_stage, round: inst.round, stages: inst.approval_snapshot.stages },
      steps: steps.rows.map((s) => ({
        ...s,
        approvers: approvers.rows.filter((a) => a.step_id === s.id).map(({ user_id, pending, source }) => ({ user_id, pending, source })),
      })),
      decisions: decisions.rows,
    };
  }

  // ---------------------------------------------------------------- internals

  private ctx(): { tenantId: string; userId?: string } {
    const c = currentDbContext();
    return { tenantId: c.tenantId, userId: c.userId || undefined };
  }

  private async lockInstance(tx: PoolClient, tenantId: string, taskId: string): Promise<InstanceRow> {
    const { rows } = await tx.query<InstanceRow>(
      `SELECT * FROM app.approval_instance WHERE tenant_id = $1 AND task_id = $2 FOR UPDATE`,
      [tenantId, taskId],
    );
    if (!rows[0]) throw notFound('Approval');
    return rows[0];
  }

  private async openStepOf(tx: PoolClient, tenantId: string, instanceId: string): Promise<StepRow | undefined> {
    const { rows } = await tx.query<StepRow>(
      `SELECT id, stage_index, stage_key, round, rule, state FROM app.approval_step
        WHERE tenant_id = $1 AND instance_id = $2 AND state = 'open'`,
      [tenantId, instanceId],
    );
    return rows[0];
  }

  /** The pending approver the user acts as: themselves, or a delegator with an active delegation. */
  private async actingFor(tx: PoolClient, tenantId: string, stepId: string, userId: string): Promise<string | null> {
    const { rows } = await tx.query<{ user_id: string }>(
      `SELECT a.user_id FROM app.approval_step_approver a
        WHERE a.tenant_id = $1 AND a.step_id = $2 AND a.pending
          AND (a.user_id = $3 OR a.user_id = ANY (app.delegators_of($1, $3, now())))
        ORDER BY (a.user_id = $3) DESC, a.user_id LIMIT 1`,
      [tenantId, stepId, userId],
    );
    const r = rows[0];
    if (!r) throw forbidden('not_an_approver', 'You are not an approver of this step');
    return r.user_id === userId ? null : r.user_id;
  }

  private async openStep(tx: PoolClient, tenantId: string, taskId: string, instanceId: string, stage: SnapshotStage, round: number): Promise<string> {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO app.approval_step (tenant_id, instance_id, task_id, stage_index, stage_key, round, rule)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [tenantId, instanceId, taskId, stage.index, stage.key, round, stage.rule],
    );
    const stepId = rows[0]!.id;
    await tx.query(
      `INSERT INTO app.approval_step_approver (tenant_id, step_id, user_id, task_id)
       SELECT $1, $2, u, $3 FROM unnest($4::uuid[]) AS u`,
      [tenantId, stepId, taskId, stage.approvers],
    );
    await emitEvent(tx, 'approval.step_opened.v1', 'task', taskId, tenantId, {
      task_id: taskId,
      instance_id: instanceId,
      step_id: stepId,
      stage_key: stage.key,
      stage_index: stage.index,
      round,
      approvers: stage.approvers,
      sla_minutes: stage.slaMinutes,
    });
    return stepId;
  }

  private async closeStep(tx: PoolClient, tenantId: string, taskId: string, step: StepRow, outcome: string, inst: InstanceRow): Promise<void> {
    const stage = inst.approval_snapshot.stages[step.stage_index];
    await tx.query(`UPDATE app.approval_step SET state = $3, closed_at = now() WHERE tenant_id = $1 AND id = $2`, [tenantId, step.id, outcome]);
    await tx.query(`UPDATE app.approval_step_approver SET pending = false WHERE tenant_id = $1 AND step_id = $2 AND pending`, [tenantId, step.id]);
    await emitEvent(tx, 'approval.step_closed.v1', 'task', taskId, tenantId, {
      task_id: taskId,
      step_id: step.id,
      stage_key: step.stage_key,
      outcome,
      // Lets the SLA engine ignore stages that never had a timer.
      has_sla: typeof stage?.slaMinutes === 'number',
    });
  }

  private async complete(tx: PoolClient, tenantId: string, inst: InstanceRow, outcome: 'approved' | 'rejected' | 'cancelled'): Promise<void> {
    await tx.query(`UPDATE app.approval_instance SET state = $3, completed_at = now() WHERE tenant_id = $1 AND id = $2`, [
      tenantId,
      inst.id,
      outcome,
    ]);
    await emitEvent(tx, 'approval.completed.v1', 'task', inst.task_id, tenantId, {
      task_id: inst.task_id,
      instance_id: inst.id,
      outcome,
    });
  }

  /** Resolves approver rules to active user ids, excluding the requester (separation of duties). */
  private async resolveApprovers(
    tx: PoolClient,
    tenantId: string,
    rules: ApproverRule[],
    requesterId: string,
    managerId: string | null,
    context: Record<string, unknown>,
  ): Promise<string[]> {
    const users = new Set<string>();
    for (const r of rules) {
      let ids: string[] = [];
      switch (r.type) {
        case 'user':
          ids = [r.userId];
          break;
        case 'manager_of_requester':
          ids = managerId ? [managerId] : [];
          break;
        case 'field_user': {
          const v = context[r.field];
          ids = typeof v === 'string' ? [v] : [];
          break;
        }
        case 'group':
          ids = (
            await tx.query<{ user_id: string }>(
              `SELECT m.user_id FROM app.app_group_member m JOIN app.app_group g ON g.tenant_id = m.tenant_id AND g.id = m.group_id
                WHERE m.tenant_id = $1 AND m.group_id = $2 AND g.active`,
              [tenantId, r.groupId],
            )
          ).rows.map((x) => x.user_id);
          break;
        case 'role':
          ids = (
            await tx.query<{ user_id: string }>(
              `SELECT g.user_id FROM app.app_role_grant g WHERE g.tenant_id = $1 AND g.role = $2 AND g.user_id IS NOT NULL
               UNION
               SELECT m.user_id FROM app.app_role_grant g
                 JOIN app.app_group_member m ON m.tenant_id = g.tenant_id AND m.group_id = g.group_id
                WHERE g.tenant_id = $1 AND g.role = $2`,
              [tenantId, r.role],
            )
          ).rows.map((x) => x.user_id);
          break;
        default:
          break;
      }
      ids.forEach((id) => users.add(id));
    }
    users.delete(requesterId);
    if (users.size === 0) return [];
    const active = await tx.query<{ id: string }>(
      `SELECT id FROM app.app_user WHERE tenant_id = $1 AND id = ANY ($2::uuid[]) AND active AND NOT is_system ORDER BY id`,
      [tenantId, [...users].filter((u) => /^[0-9a-f-]{36}$/i.test(u))],
    );
    return active.rows.map((r) => r.id);
  }
}
