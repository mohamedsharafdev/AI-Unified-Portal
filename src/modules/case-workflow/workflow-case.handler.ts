import { Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AttachmentService } from '../../platform/attachment/public-api';
import type { FormSchema } from '../../platform/renderer/public-api';
import type { RequestData, TaskKey, TaskTypeHandler } from '../../platform/task/public-api';
import { CASE_FULFILMENT, WORKFLOW_CASE } from './constants';

export { WORKFLOW_CASE } from './constants';

interface CaseRow {
  service_version_id: string;
  form_version_id: string;
  form_data: Record<string, unknown>;
  current_stage: string | null;
  outcome: string | null;
  case_state: string;
}

/**
 * BaseTask handler of workflow_case. Stores the request in the extension row;
 * the database copies the service, form and workflow versions from the
 * service version so they cannot disagree (tg_workflow_case_versions).
 */
@Injectable()
export class WorkflowCaseHandler implements TaskTypeHandler {
  readonly sysClassName = WORKFLOW_CASE;

  /** Attachments are checked in the API process only (the worker never submits). */
  constructor(@Optional() private readonly attachments?: AttachmentService) {}

  async saveRequest(tx: PoolClient, key: TaskKey, request: RequestData, isNew: boolean): Promise<void> {
    if (isNew) {
      await tx.query(
        `INSERT INTO app.workflow_case (tenant_id, id, service_version_id, form_data, case_state)
         SELECT $1, $2, $3, $4, CASE WHEN t.state = 'draft' THEN 'draft' ELSE 'awaiting_approval' END
           FROM app.task t WHERE t.tenant_id = $1 AND t.id = $2`,
        [key.tenantId, key.taskId, request.serviceVersionId, request.formData],
      );
      return;
    }
    // Drafts and returned requests are edited; the versions stay those the request was started on.
    await tx.query(
      `UPDATE app.workflow_case SET form_data = $3,
              case_state = CASE WHEN case_state = 'draft' AND (SELECT state FROM app.task WHERE tenant_id = $1 AND id = $2) <> 'draft'
                                THEN 'awaiting_approval' ELSE case_state END
        WHERE tenant_id = $1 AND id = $2`,
      [key.tenantId, key.taskId, request.formData],
    );
  }

  async loadRequest(tx: PoolClient, key: TaskKey): Promise<RequestData | null> {
    const r = await this.row(tx, key);
    return r ? { serviceVersionId: r.service_version_id, formVersionId: r.form_version_id, formData: r.form_data } : null;
  }

  async detail(tx: PoolClient, key: TaskKey): Promise<Record<string, unknown>> {
    const r = await this.row(tx, key);
    return r ? { currentStage: r.current_stage, outcome: r.outcome, caseState: r.case_state } : {};
  }

  /** Every attachment field holds files of this request that passed the virus scan (mandatory attachments). */
  async validateSubmit(_tx: PoolClient, key: TaskKey, request: RequestData, form: FormSchema): Promise<{ field: string; code: string; message: string }[]> {
    const fields = form.fields.filter((f) => f.type === 'attachment' && Array.isArray(request.formData[f.key]));
    if (fields.length === 0) return [];
    if (!this.attachments) return fields.map((f) => ({ field: f.key, code: 'invalid', message: 'attachments cannot be checked here' }));
    const files = new Map((await this.attachments.list(key.taskId)).map((a) => [a.id, a]));
    const errors: { field: string; code: string; message: string }[] = [];
    for (const f of fields) {
      for (const id of request.formData[f.key] as string[]) {
        const a = files.get(id);
        if (!a) errors.push({ field: f.key, code: 'invalid', message: 'a file does not belong to this request' });
        else if (a.status !== 'clean') errors.push({ field: f.key, code: 'invalid', message: `${a.fileName} is not ready yet (${a.status.replace('_', ' ')})` });
      }
    }
    return errors;
  }

  private async row(tx: PoolClient, key: TaskKey): Promise<CaseRow | undefined> {
    const { rows } = await tx.query<CaseRow>(
      `SELECT service_version_id, form_version_id, form_data, current_stage, outcome, case_state
         FROM app.workflow_case WHERE tenant_id = $1 AND id = $2`,
      [key.tenantId, key.taskId],
    );
    return rows[0];
  }
}

/** Fulfilment tasks are created by the lifecycle, never from the catalog. */
@Injectable()
export class CaseFulfilmentHandler implements TaskTypeHandler {
  readonly sysClassName = CASE_FULFILMENT;

  async saveRequest(): Promise<void> {
    throw new Error('Fulfilment tasks are created by Case Workflow, not from the catalog');
  }

  async loadRequest(): Promise<RequestData | null> {
    return null;
  }

  async detail(tx: PoolClient, key: TaskKey): Promise<Record<string, unknown>> {
    const { rows } = await tx.query<{ case_id: string; item_key: string; instructions: string; outcome: string | null; note: string; completed_by: string | null }>(
      `SELECT case_id, item_key, instructions, outcome, note, completed_by FROM app.case_fulfilment WHERE tenant_id = $1 AND id = $2`,
      [key.tenantId, key.taskId],
    );
    const r = rows[0];
    return r ? { caseId: r.case_id, itemKey: r.item_key, instructions: r.instructions, outcome: r.outcome, note: r.note, completedBy: r.completed_by } : {};
  }
}
