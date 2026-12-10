-- Up Migration
-- Admin insights: who may read them, and a person's activity log.
-- Dashboard and module report figures are read in read-only worker transactions
-- (tenant-isolated by RLS) after the API checks app.ctx_is_insights_reader().

SET LOCAL lock_timeout = '5s';

-- Tenant-wide Studio admins (people admins) and tenant-wide Studio auditors.
CREATE OR REPLACE FUNCTION app.ctx_is_insights_reader() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  SELECT app.ctx_is_people_admin() OR (app.ctx_has_role('studio.auditor') AND app.studio_has_role('auditor', NULL, NULL));
$$;
GRANT EXECUTE ON FUNCTION app.ctx_is_insights_reader() TO app_rw, app_ro;

CREATE INDEX IF NOT EXISTS approval_decision_actor_idx ON app.approval_decision (tenant_id, actor_id, decided_at DESC);

-- Dashboard and report figures (measured on 1.2M tasks: docs/db/explain-baselines.md).
-- Open requests: counted from a small partial index (index-only scan).
CREATE INDEX IF NOT EXISTS task_open_root_idx ON app.task (tenant_id)
  WHERE closed_at IS NULL AND deleted_at IS NULL AND parent_id IS NULL AND state <> 'draft';
-- Requests submitted in a period.
CREATE INDEX IF NOT EXISTS task_created_root_idx ON app.task (tenant_id, created_at) WHERE parent_id IS NULL AND deleted_at IS NULL;
-- Requests closed in a period.
CREATE INDEX IF NOT EXISTS task_closed_root_idx ON app.task (tenant_id, closed_at) WHERE closed_at IS NOT NULL AND parent_id IS NULL AND deleted_at IS NULL;
-- Overdue requests: running request-level timers by due time.
CREATE INDEX IF NOT EXISTS task_sla_overdue_idx ON app.task_sla (tenant_id, due_at) WHERE state = 'running' AND scope = 'task';
-- Case Workflow report: requests of a period.
CREATE INDEX IF NOT EXISTS workflow_case_created_idx ON app.workflow_case (tenant_id, created_at);

-- A person's activity in the current tenant, newest first: the changes they made
-- (from the audit trail, without the changed values) and their approval decisions.
-- Only a few identifying keys of each row are returned. Readers only.
CREATE OR REPLACE FUNCTION app.user_activity(p_user uuid, p_before timestamptz, p_limit integer)
RETURNS TABLE (occurred_at timestamptz, kind text, table_name text, action text, row_id text, changed_fields text[], summary jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF NOT app.ctx_is_insights_reader() THEN
    RAISE EXCEPTION 'activity log needs a Studio admin or auditor' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT * FROM (
    SELECT a.occurred_at, 'change'::text, regexp_replace(a.table_name, '^app\.', ''), a.action, a.row_pk ->> 'id', a.changed_fields,
           (SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb)
              FROM jsonb_each(coalesce(a.new_data, a.old_data)) AS e(k, v)
             WHERE k IN ('number', 'state', 'code', 'name', 'display_name', 'role', 'status', 'disabled_at', 'user_id', 'group_id', 'delegate_id'))
      FROM app.sys_audit a
     WHERE a.tenant_id = app.ctx_tenant() AND a.actor_id = p_user AND a.occurred_at < p_before
       -- What a person does, not the rows the platform writes on their behalf (approval instances, steps, case rows).
       AND a.table_name IN ('app.task', 'app.attachment', 'app.delegation', 'app.app_user', 'app.app_group', 'app.app_group_member',
                            'app.app_role_grant', 'app.org_unit', 'app.studio_change_request', 'app.studio_role_assignment',
                            'app.notification_template', 'app.service_audience', 'app.tenant_idp', 'app.calendar_holiday', 'app.company')
       AND a.occurred_at > p_before - interval '366 days'
    UNION ALL
    SELECT d.decided_at, 'decision'::text, 'approval_decision'::text, d.decision, d.task_id::text, NULL::text[],
           jsonb_build_object('number', t.number, 'on_behalf_of', d.on_behalf_of)
      FROM app.approval_decision d
      JOIN app.task t ON t.tenant_id = d.tenant_id AND t.id = d.task_id
     WHERE d.tenant_id = app.ctx_tenant() AND d.actor_id = p_user AND d.decided_at < p_before
  ) x
  ORDER BY 1 DESC
  LIMIT least(greatest(p_limit, 1), 200);
END;
$$;
REVOKE ALL ON FUNCTION app.user_activity(uuid, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.user_activity(uuid, timestamptz, integer) TO app_rw;

-- For reports (function calls keep each table read by its owning area):
-- whether a task's request-level SLA is breached (open and past due, or closed late),
-- No SET clause, so the planner can inline it into a report query (every name is schema-qualified).
CREATE OR REPLACE FUNCTION app.task_is_late(p_tenant uuid, p_task uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM app.task_sla s
                  WHERE s.tenant_id = p_tenant AND s.task_id = p_task AND s.scope = 'task' AND s.state <> 'cancelled'
                    AND (s.breached_at IS NOT NULL OR (s.state = 'running' AND s.due_at < pg_catalog.now())));
$$;
-- and a service's code and names from its latest published version (else its latest version).
CREATE OR REPLACE FUNCTION app.service_label(p_service uuid) RETURNS TABLE (code text, name text, name_ar text)
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  SELECT s.code, v.name, v.name_ar
    FROM app.service s
    JOIN LATERAL (SELECT sv.name, sv.name_ar FROM app.service_version sv
                   WHERE sv.tenant_id = s.tenant_id AND sv.service_id = s.id
                   ORDER BY (sv.status = 'published') DESC, sv.version_no DESC LIMIT 1) v ON true
   WHERE s.tenant_id = app.ctx_tenant() AND s.id = p_service;
$$;
GRANT EXECUTE ON FUNCTION app.task_is_late(uuid, uuid), app.service_label(uuid) TO app_rw, app_worker, app_ro;

-- Down Migration
DROP FUNCTION IF EXISTS app.service_label(uuid);
DROP FUNCTION IF EXISTS app.task_is_late(uuid, uuid);
DROP FUNCTION IF EXISTS app.user_activity(uuid, timestamptz, integer);
DROP INDEX IF EXISTS app.workflow_case_created_idx;
DROP INDEX IF EXISTS app.task_sla_overdue_idx;
DROP INDEX IF EXISTS app.task_closed_root_idx;
DROP INDEX IF EXISTS app.task_created_root_idx;
DROP INDEX IF EXISTS app.task_open_root_idx;
DROP INDEX IF EXISTS app.approval_decision_actor_idx;
DROP FUNCTION IF EXISTS app.ctx_is_insights_reader();
