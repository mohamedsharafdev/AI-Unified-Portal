-- Up Migration
-- Home page figures (Masar home, 10 Dec 2026).
-- An approval step's deadline from its stage SLA: when the clock started, the warning point and the
-- due time (NULL when the stage has no SLA). Owned by the SLA area; the approval inbox and the
-- "decided on time" figure read stage deadlines through it instead of the SLA tables.
-- No SET clause, so the planner can inline it (every name is schema-qualified).
CREATE OR REPLACE FUNCTION app.step_deadline(p_tenant uuid, p_step uuid)
RETURNS TABLE (started_at timestamptz, warning_at timestamptz, due_at timestamptz, breached_at timestamptz, state text)
LANGUAGE sql STABLE AS $$
  SELECT s.started_at, s.warning_at, s.due_at, s.breached_at, s.state
    FROM app.task_sla s
   WHERE s.tenant_id = p_tenant AND s.stage_ref = p_step AND s.scope = 'stage' AND s.state <> 'cancelled';
$$;
GRANT EXECUTE ON FUNCTION app.step_deadline(uuid, uuid) TO app_rw, app_worker, app_ro;

-- "Needs your changes" on the home page: approvals sent back to the requester (few at any time).
CREATE INDEX IF NOT EXISTS approval_instance_returned_idx ON app.approval_instance (tenant_id, task_id) WHERE state = 'returned';

-- Down Migration
DROP INDEX IF EXISTS app.approval_instance_returned_idx;
DROP FUNCTION IF EXISTS app.step_deadline(uuid, uuid);
