-- Up Migration
-- Reports overview (Masar reports page, 10 Dec 2026).
-- A request's own time limit in hours, from its request-level SLA (NULL when it has none).
-- Owned by the SLA area; module reports read the limit through it instead of the SLA tables.
-- No SET clause, so the planner can inline it (every name is schema-qualified).
CREATE OR REPLACE FUNCTION app.task_limit_hours(p_tenant uuid, p_task uuid) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT (extract(epoch FROM s.due_at - s.started_at) / 3600)::numeric
    FROM app.task_sla s
   WHERE s.tenant_id = p_tenant AND s.task_id = p_task AND s.scope = 'task' AND s.state <> 'cancelled'
   ORDER BY s.started_at DESC
   LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION app.task_limit_hours(uuid, uuid) TO app_rw, app_worker, app_ro;

-- Down Migration
DROP FUNCTION IF EXISTS app.task_limit_hours(uuid, uuid);
