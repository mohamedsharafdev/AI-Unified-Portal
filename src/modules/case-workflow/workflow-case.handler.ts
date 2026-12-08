import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { RequestData, TaskKey, TaskTypeHandler } from '../../platform/task/public-api';

export const WORKFLOW_CASE = 'workflow_case';

interface CaseRow {
  service_version_id: string;
  form_version_id: string;
  form_data: Record<string, unknown>;
  current_stage: string | null;
  outcome: string | null;
  case_type_id: string | null;
}

/**
 * BaseTask handler of workflow_case. Stores the request in the extension row;
 * the database copies the service, form and workflow versions from the
 * service version so they cannot disagree (tg_workflow_case_versions).
 */
@Injectable()
export class WorkflowCaseHandler implements TaskTypeHandler {
  readonly sysClassName = WORKFLOW_CASE;

  async saveRequest(tx: PoolClient, key: TaskKey, request: RequestData, isNew: boolean): Promise<void> {
    if (isNew) {
      await tx.query(
        `INSERT INTO app.workflow_case (tenant_id, id, service_version_id, form_data) VALUES ($1, $2, $3, $4)`,
        [key.tenantId, key.taskId, request.serviceVersionId, request.formData],
      );
      return;
    }
    // Only drafts are edited; the versions stay those the draft was started on.
    await tx.query(`UPDATE app.workflow_case SET form_data = $3 WHERE tenant_id = $1 AND id = $2`, [key.tenantId, key.taskId, request.formData]);
  }

  async loadRequest(tx: PoolClient, key: TaskKey): Promise<RequestData | null> {
    const r = await this.row(tx, key);
    return r ? { serviceVersionId: r.service_version_id, formVersionId: r.form_version_id, formData: r.form_data } : null;
  }

  async detail(tx: PoolClient, key: TaskKey): Promise<Record<string, unknown>> {
    const r = await this.row(tx, key);
    return r ? { currentStage: r.current_stage, outcome: r.outcome, caseTypeId: r.case_type_id } : {};
  }

  private async row(tx: PoolClient, key: TaskKey): Promise<CaseRow | undefined> {
    const { rows } = await tx.query<CaseRow>(
      `SELECT service_version_id, form_version_id, form_data, current_stage, outcome, case_type_id
         FROM app.workflow_case WHERE tenant_id = $1 AND id = $2`,
      [key.tenantId, key.taskId],
    );
    return rows[0];
  }
}
