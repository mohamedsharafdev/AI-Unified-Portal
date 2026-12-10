import { Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { emitEvent, isPgError } from '../shared/database/sql';
import { conflict, invalid, notFound } from '../shared/errors/domain-error';

export interface DelegationView {
  id: string;
  delegatorId: string;
  delegateId: string;
  validFrom: string;
  validTo: string;
  reason: string;
  revokedAt: string | null;
}

/**
 * Time-boxed delegation for absent approvers. One hop only: a delegate acts for
 * the delegator, never for the delegator's own delegators. Overlapping
 * delegations from one person are rejected by an exclusion constraint.
 */
@Injectable()
export class DelegationService {
  async create(input: { delegateId: string; validFrom: Date; validTo: Date; reason?: string; delegatorId?: string }): Promise<DelegationView> {
    const tx = currentTx();
    const ctx = currentDbContext();
    const delegatorId = input.delegatorId ?? ctx.userId;
    if (!delegatorId) throw invalid('delegator_required', 'Delegator is required');
    if (input.validTo <= input.validFrom) throw invalid('delegation_range', 'validTo must be after validFrom');
    try {
      const { rows } = await tx.query(
        `INSERT INTO app.delegation (tenant_id, delegator_id, delegate_id, valid, reason)
         VALUES ($1, $2, $3, tstzrange($4, $5, '[)'), $6)
         RETURNING id, delegator_id, delegate_id, lower(valid) AS valid_from, upper(valid) AS valid_to, reason, revoked_at`,
        [ctx.tenantId, delegatorId, input.delegateId, input.validFrom, input.validTo, input.reason ?? ''],
      );
      const view = toView(rows[0]);
      await emitEvent(tx, 'delegation.changed.v1', 'delegation', view.id, ctx.tenantId, { delegation_id: view.id, action: 'created' });
      return view;
    } catch (e) {
      if (isPgError(e, '23P01', 'delegation_no_overlap')) throw conflict('delegation_overlap', 'An active delegation already covers this period');
      if (isPgError(e, '23514', 'delegation_self_ck')) throw invalid('delegation_self', 'You cannot delegate to yourself');
      if (isPgError(e, '23514', 'delegation_max_length_ck')) throw invalid('delegation_too_long', 'A delegation lasts at most one year');
      throw e;
    }
  }

  /**
   * Worker side: delegates a requester's approvals for an approved absence (its first
   * and last day, inclusive, in the tenant's time zone). The delegate defaults to the
   * requester's manager. Returns the delegation id, or null when nothing was created:
   * no delegate, the same person, already created for this request, or the requester
   * already has a delegation over those days (theirs is kept).
   */
  async createForAbsence(
    tx: PoolClient,
    tenantId: string,
    input: { taskId: string; requesterId: string; delegateId: string | null; from: string; to: string; reason: string },
  ): Promise<string | null> {
    const done = await tx.query(`SELECT id FROM app.delegation WHERE tenant_id = $1 AND source_task_id = $2`, [tenantId, input.taskId]);
    if (done.rows[0]) return null;
    let delegateId = input.delegateId;
    if (!delegateId) {
      const m = await tx.query<{ manager_id: string | null }>(`SELECT manager_id FROM app.app_user WHERE tenant_id = $1 AND id = $2`, [tenantId, input.requesterId]);
      delegateId = m.rows[0]?.manager_id ?? null;
    }
    if (!delegateId || delegateId === input.requesterId) return null;
    await tx.query('SAVEPOINT absence_delegation');
    try {
      const { rows } = await tx.query<{ id: string; valid_from: Date; valid_to: Date }>(
        `INSERT INTO app.delegation (tenant_id, delegator_id, delegate_id, valid, reason, source_task_id)
         SELECT $1, $2, $3, tstzrange(greatest(now(), ($4::date)::timestamp AT TIME ZONE z), (($5::date + 1)::timestamp AT TIME ZONE z), '[)'), $6, $7
           FROM (SELECT app.tenant_timezone($1) AS z) tz
          WHERE (($5::date + 1)::timestamp AT TIME ZONE z) > now()
         RETURNING id`,
        [tenantId, input.requesterId, delegateId, input.from, input.to, input.reason.slice(0, 500), input.taskId],
      );
      await tx.query('RELEASE SAVEPOINT absence_delegation');
      const id = rows[0]?.id;
      if (!id) return null;
      await emitEvent(tx, 'delegation.changed.v1', 'delegation', id, tenantId, { delegation_id: id, action: 'created', source_task_id: input.taskId });
      return id;
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT absence_delegation');
      if (isPgError(e, '23P01', 'delegation_no_overlap') || isPgError(e, '23514', 'delegation_max_length_ck') || isPgError(e, '23514', 'delegation_range_ck')) {
        this.log.warn(`absence ${input.taskId}: no delegation created (${(e as { constraint?: string }).constraint})`);
        return null;
      }
      throw e;
    }
  }

  private readonly log = new Logger(DelegationService.name);

  async revoke(id: string): Promise<void> {
    const tx = currentTx();
    const ctx = currentDbContext();
    const r = await tx.query(`UPDATE app.delegation SET revoked_at = now() WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL`, [
      ctx.tenantId,
      id,
    ]);
    if (r.rowCount === 0) throw notFound('Active delegation');
    await emitEvent(tx, 'delegation.changed.v1', 'delegation', id, ctx.tenantId, { delegation_id: id, action: 'revoked' });
  }

  async mine(): Promise<DelegationView[]> {
    const tx = currentTx();
    const ctx = currentDbContext();
    const { rows } = await tx.query(
      `SELECT id, delegator_id, delegate_id, lower(valid) AS valid_from, upper(valid) AS valid_to, reason, revoked_at
         FROM app.delegation WHERE tenant_id = $1 AND (delegator_id = $2 OR delegate_id = $2)
        ORDER BY lower(valid) DESC LIMIT 200`,
      [ctx.tenantId, ctx.userId],
    );
    return rows.map(toView);
  }
}

function toView(r: Record<string, unknown>): DelegationView {
  return {
    id: r.id as string,
    delegatorId: r.delegator_id as string,
    delegateId: r.delegate_id as string,
    validFrom: (r.valid_from as Date).toISOString(),
    validTo: (r.valid_to as Date).toISOString(),
    reason: r.reason as string,
    revokedAt: r.revoked_at ? (r.revoked_at as Date).toISOString() : null,
  };
}
