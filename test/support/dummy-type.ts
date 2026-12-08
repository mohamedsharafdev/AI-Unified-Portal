import type { PoolClient } from 'pg';
import type { RequestData, TaskKey, TaskTypeHandler } from '../../src/platform/task/task-type-registry';

/**
 * Handler of the test-only class test_dummy. It stores request data in its
 * extension row exactly as a real type would, and nothing more: the contract
 * tests prove the platform works through this interface alone.
 */
export class DummyTypeHandler implements TaskTypeHandler {
  readonly sysClassName = 'test_dummy';

  async saveRequest(tx: PoolClient, key: TaskKey, request: RequestData, isNew: boolean): Promise<void> {
    if (isNew) {
      await tx.query(`INSERT INTO app.test_dummy (tenant_id, id, dummy_payload) VALUES ($1, $2, $3)`, [key.tenantId, key.taskId, JSON.stringify(request)]);
    } else {
      await tx.query(`UPDATE app.test_dummy SET dummy_payload = $3 WHERE tenant_id = $1 AND id = $2`, [key.tenantId, key.taskId, JSON.stringify(request)]);
    }
  }

  async loadRequest(tx: PoolClient, key: TaskKey): Promise<RequestData | null> {
    const { rows } = await tx.query(`SELECT dummy_payload FROM app.test_dummy WHERE tenant_id = $1 AND id = $2`, [key.tenantId, key.taskId]);
    const p = rows[0]?.dummy_payload;
    return p && p.serviceVersionId ? (p as RequestData) : null;
  }

  async detail(tx: PoolClient, key: TaskKey): Promise<Record<string, unknown>> {
    const { rows } = await tx.query(`SELECT version FROM app.test_dummy WHERE tenant_id = $1 AND id = $2`, [key.tenantId, key.taskId]);
    return { extensionVersion: rows[0]?.version ?? null };
  }
}
