import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { RequestData, TaskKey, TaskTypeHandler } from '../../platform/task/public-api';
import { CTS_CORRESPONDENCE, CTS_DELIVERY } from './constants';

interface CorrespondenceRow {
  direction: string;
  service_version_id: string | null;
  form_version_id: string | null;
  form_data: Record<string, unknown>;
  cts_state: string;
  classification: string;
  from_unit_id: string | null;
  from_party_id: string | null;
  external_ref: string | null;
  external_date: string | null;
  document_date: string;
  due_at: Date | null;
  tags: string[];
}

/**
 * BaseTask handler of cts_correspondence. A memo started from a Studio template
 * (a service of class cts_correspondence) is an internal letter. The sending
 * department is the author's department from the employee list, never chosen;
 * the database copies the form version from the service version.
 */
@Injectable()
export class CtsCorrespondenceHandler implements TaskTypeHandler {
  readonly sysClassName = CTS_CORRESPONDENCE;

  async saveRequest(tx: PoolClient, key: TaskKey, request: RequestData, isNew: boolean): Promise<void> {
    if (isNew) {
      await tx.query(
        `INSERT INTO app.cts_correspondence (tenant_id, id, direction, service_version_id, form_data, cts_state, from_unit_id)
         SELECT $1, $2, 'internal', $3, $4,
                CASE WHEN t.state = 'draft' THEN 'draft' ELSE 'awaiting_approval' END,
                (SELECT u.org_unit_id FROM app.app_user u WHERE u.tenant_id = $1 AND u.id = t.opened_by)
           FROM app.task t WHERE t.tenant_id = $1 AND t.id = $2`,
        [key.tenantId, key.taskId, request.serviceVersionId, request.formData],
      );
      return;
    }
    await tx.query(
      `UPDATE app.cts_correspondence SET form_data = $3,
              cts_state = CASE WHEN cts_state = 'draft' AND (SELECT state FROM app.task WHERE tenant_id = $1 AND id = $2) <> 'draft'
                               THEN 'awaiting_approval' ELSE cts_state END
        WHERE tenant_id = $1 AND id = $2`,
      [key.tenantId, key.taskId, request.formData],
    );
    // The memo's subject is its title everywhere (inbox, lists, notifications), also when it comes with the submit.
    const subject = typeof request.formData.subject === 'string' ? request.formData.subject.trim().slice(0, 160) : '';
    if (subject)
      await tx.query(`UPDATE app.task SET short_description = $3 WHERE tenant_id = $1 AND id = $2 AND short_description <> $3`, [
        key.tenantId,
        key.taskId,
        subject,
      ]);
  }

  async loadRequest(tx: PoolClient, key: TaskKey): Promise<RequestData | null> {
    const r = await this.row(tx, key);
    if (!r?.service_version_id || !r.form_version_id) return null;
    return {
      serviceVersionId: r.service_version_id,
      formVersionId: r.form_version_id,
      formData: r.form_data,
    };
  }

  async detail(tx: PoolClient, key: TaskKey): Promise<Record<string, unknown>> {
    const r = await this.row(tx, key);
    if (!r) return {};
    return {
      direction: r.direction,
      ctsState: r.cts_state,
      classification: r.classification,
      fromUnitId: r.from_unit_id,
      fromPartyId: r.from_party_id,
      externalRef: r.external_ref,
      externalDate: r.external_date,
      documentDate: r.document_date,
      dueAt: r.due_at,
      tags: r.tags,
    };
  }

  /**
   * Sent: the memo takes its official reference now, so every notification and list names it by
   * that reference from the first approver on (not by its task number).
   */
  async beforeWorkflow(tx: PoolClient, key: TaskKey): Promise<void> {
    // A memo whose department has no code yet is still sent; it takes its reference later, as before.
    await tx.query('SAVEPOINT cts_reference');
    try {
      await tx.query(`SELECT app.cts_assign_reference($1, $2)`, [key.tenantId, key.taskId]);
      await tx.query('RELEASE SAVEPOINT cts_reference');
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT cts_reference');
    }
  }

  /** The Studio flow the author chose for this memo; none: the memo service's own flow. */
  async approvalDefinitionFor(tx: PoolClient, key: TaskKey): Promise<string | null> {
    const { rows } = await tx.query<{ workflow_version_id: string | null }>(
      `SELECT workflow_version_id FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2`,
      [key.tenantId, key.taskId],
    );
    return rows[0]?.workflow_version_id ?? null;
  }

  private async row(tx: PoolClient, key: TaskKey): Promise<CorrespondenceRow | undefined> {
    const { rows } = await tx.query<CorrespondenceRow>(
      `SELECT direction, service_version_id, form_version_id, form_data, cts_state, classification, from_unit_id,
              from_party_id, external_ref, external_date::text AS external_date, document_date::text AS document_date, due_at, tags
         FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2`,
      [key.tenantId, key.taskId],
    );
    return rows[0];
  }
}

/** Delivery tasks are created by CTS when a letter is sent, never from the catalog. */
@Injectable()
export class CtsDeliveryHandler implements TaskTypeHandler {
  readonly sysClassName = CTS_DELIVERY;

  async saveRequest(): Promise<void> {
    throw new Error('Delivery tasks are created by CTS when a letter is sent, not from the catalog');
  }

  async loadRequest(): Promise<RequestData | null> {
    return null;
  }

  async detail(tx: PoolClient, key: TaskKey): Promise<Record<string, unknown>> {
    const { rows } = await tx.query<{
      correspondence_id: string;
      purpose: string;
      read_at: Date | null;
      done_at: Date | null;
    }>(`SELECT correspondence_id, purpose, read_at, done_at FROM app.cts_delivery WHERE tenant_id = $1 AND id = $2`, [key.tenantId, key.taskId]);
    const r = rows[0];
    return r
      ? {
          correspondenceId: r.correspondence_id,
          purpose: r.purpose,
          readAt: r.read_at,
          doneAt: r.done_at,
        }
      : {};
  }
}
