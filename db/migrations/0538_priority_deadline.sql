-- Up Migration
-- Deadlines by priority (plan P1, P3). An admin picks a named deadline from the Studio library for
-- each priority ("Urgent: 4 working hours, escalate to ..."); an approval stage with no time of its
-- own takes the one for the request's priority, and so do the work items a module opts in (a memo
-- copy sent for action). A named deadline can also remind again after it passes: every N minutes,
-- up to M times (sla.reminder.v1, sent through the notification templates like warnings).

SET LOCAL lock_timeout = '5s';

ALTER TABLE app.sla_policy
  ADD COLUMN remind_every_minutes integer,
  ADD COLUMN max_reminders smallint NOT NULL DEFAULT 0,
  ADD CONSTRAINT sla_policy_remind_ck CHECK (
    (remind_every_minutes IS NULL AND max_reminders = 0)
    OR (remind_every_minutes BETWEEN 15 AND 10080 AND max_reminders BETWEEN 1 AND 10));

CREATE TABLE app.priority_deadline (
  tenant_id      uuid        NOT NULL,
  priority       smallint    NOT NULL,
  sla_policy_id  uuid        NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT priority_deadline_pkey PRIMARY KEY (tenant_id, priority),
  CONSTRAINT priority_deadline_priority_fk FOREIGN KEY (priority) REFERENCES app.task_priority (code) ON DELETE RESTRICT,
  CONSTRAINT priority_deadline_policy_fk FOREIGN KEY (tenant_id, sla_policy_id) REFERENCES app.sla_policy (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE app.priority_deadline ENABLE ROW LEVEL SECURITY;
CREATE POLICY priority_deadline_tenant_isolation ON app.priority_deadline AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY priority_deadline_read ON app.priority_deadline FOR SELECT TO app_rw, app_worker, app_ro USING (true);
CREATE POLICY priority_deadline_admin ON app.priority_deadline FOR ALL TO app_rw
  USING ((SELECT app.studio_has_role('admin', NULL, NULL))) WITH CHECK ((SELECT app.studio_has_role('admin', NULL, NULL)));
GRANT SELECT ON app.priority_deadline TO app_rw, app_worker, app_ro;
GRANT INSERT, UPDATE, DELETE ON app.priority_deadline TO app_rw;

-- The named deadline for a priority (active ones only), for the SLA engine.
CREATE FUNCTION app.priority_deadline_for(p_tenant uuid, p_priority smallint)
RETURNS TABLE (id uuid, name text, target_minutes integer, warning_percent integer, remind_every_minutes integer, max_reminders smallint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT p.id, p.name, p.target_minutes, p.warning_percent, p.remind_every_minutes, p.max_reminders
    FROM app.priority_deadline d JOIN app.sla_policy p ON p.tenant_id = d.tenant_id AND p.id = d.sla_policy_id
   WHERE d.tenant_id = p_tenant AND d.priority = p_priority AND p.active
$$;
REVOKE ALL ON FUNCTION app.priority_deadline_for(uuid, smallint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.priority_deadline_for(uuid, smallint) TO app_rw, app_worker;

-- Reminders after the deadline, copied onto each timer when it starts.
ALTER TABLE app.task_sla
  ADD COLUMN remind_every_minutes integer,
  ADD COLUMN max_reminders smallint NOT NULL DEFAULT 0,
  ADD COLUMN reminders_sent smallint NOT NULL DEFAULT 0,
  ADD COLUMN next_reminder_at timestamptz;
CREATE INDEX task_sla_reminder_idx ON app.task_sla (next_reminder_at) WHERE state = 'running' AND next_reminder_at IS NOT NULL;

CREATE OR REPLACE FUNCTION app.sla_scan(p_limit integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  r      record;
  fired  integer := 0;
BEGIN
  FOR r IN
    WITH due AS (
      SELECT id, tenant_id FROM app.task_sla
       WHERE state = 'running' AND breached_at IS NULL AND due_at <= now()
       ORDER BY due_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
    UPDATE app.task_sla s SET breached_at = now(), warned_at = coalesce(s.warned_at, now()),
           next_reminder_at = CASE WHEN s.max_reminders > 0 THEN now() + make_interval(mins => s.remind_every_minutes) END
      FROM due WHERE s.tenant_id = due.tenant_id AND s.id = due.id
    RETURNING s.*
  LOOP
    PERFORM app.emit_event('sla.breached.v1', 'task', r.task_id, r.tenant_id,
      jsonb_build_object('task_sla_id', r.id, 'task_id', r.task_id, 'scope', r.scope, 'stage_ref', r.stage_ref,
                         'due_at', r.due_at, 'breached_at', r.breached_at));
    fired := fired + 1;
  END LOOP;

  FOR r IN
    WITH due AS (
      SELECT id, tenant_id FROM app.task_sla
       WHERE state = 'running' AND warned_at IS NULL AND warning_at <= now()
       ORDER BY warning_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
    UPDATE app.task_sla s SET warned_at = now()
      FROM due WHERE s.tenant_id = due.tenant_id AND s.id = due.id
    RETURNING s.*
  LOOP
    PERFORM app.emit_event('sla.warning.v1', 'task', r.task_id, r.tenant_id,
      jsonb_build_object('task_sla_id', r.id, 'task_id', r.task_id, 'scope', r.scope, 'stage_ref', r.stage_ref,
                         'due_at', r.due_at));
    fired := fired + 1;
  END LOOP;

  -- Still late: remind again, every N minutes, up to the set number of times.
  FOR r IN
    WITH due AS (
      SELECT id, tenant_id FROM app.task_sla
       WHERE state = 'running' AND next_reminder_at <= now() AND reminders_sent < max_reminders
       ORDER BY next_reminder_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
    UPDATE app.task_sla s SET reminders_sent = s.reminders_sent + 1,
           next_reminder_at = CASE WHEN s.reminders_sent + 1 < s.max_reminders THEN now() + make_interval(mins => s.remind_every_minutes) END
      FROM due WHERE s.tenant_id = due.tenant_id AND s.id = due.id
    RETURNING s.*
  LOOP
    PERFORM app.emit_event('sla.reminder.v1', 'task', r.task_id, r.tenant_id,
      jsonb_build_object('task_sla_id', r.id, 'task_id', r.task_id, 'scope', r.scope, 'stage_ref', r.stage_ref,
                         'due_at', r.due_at, 'reminder', r.reminders_sent, 'of', r.max_reminders));
    fired := fired + 1;
  END LOOP;
  RETURN fired;
END
$$;
GRANT EXECUTE ON FUNCTION app.sla_scan(integer) TO app_worker;

-- Down Migration
CREATE OR REPLACE FUNCTION app.sla_scan(p_limit integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  r      record;
  fired  integer := 0;
BEGIN
  FOR r IN
    WITH due AS (
      SELECT id, tenant_id FROM app.task_sla
       WHERE state = 'running' AND breached_at IS NULL AND due_at <= now()
       ORDER BY due_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
    UPDATE app.task_sla s SET breached_at = now(), warned_at = coalesce(s.warned_at, now())
      FROM due WHERE s.tenant_id = due.tenant_id AND s.id = due.id
    RETURNING s.*
  LOOP
    PERFORM app.emit_event('sla.breached.v1', 'task', r.task_id, r.tenant_id,
      jsonb_build_object('task_sla_id', r.id, 'task_id', r.task_id, 'scope', r.scope, 'stage_ref', r.stage_ref,
                         'due_at', r.due_at, 'breached_at', r.breached_at));
    fired := fired + 1;
  END LOOP;

  FOR r IN
    WITH due AS (
      SELECT id, tenant_id FROM app.task_sla
       WHERE state = 'running' AND warned_at IS NULL AND warning_at <= now()
       ORDER BY warning_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
    UPDATE app.task_sla s SET warned_at = now()
      FROM due WHERE s.tenant_id = due.tenant_id AND s.id = due.id
    RETURNING s.*
  LOOP
    PERFORM app.emit_event('sla.warning.v1', 'task', r.task_id, r.tenant_id,
      jsonb_build_object('task_sla_id', r.id, 'task_id', r.task_id, 'scope', r.scope, 'stage_ref', r.stage_ref,
                         'due_at', r.due_at));
    fired := fired + 1;
  END LOOP;
  RETURN fired;
END
$$;
DROP INDEX IF EXISTS app.task_sla_reminder_idx;
ALTER TABLE app.task_sla DROP COLUMN next_reminder_at, DROP COLUMN reminders_sent, DROP COLUMN max_reminders, DROP COLUMN remind_every_minutes;
DROP FUNCTION IF EXISTS app.priority_deadline_for(uuid, smallint);
DROP TABLE IF EXISTS app.priority_deadline;
ALTER TABLE app.sla_policy DROP CONSTRAINT sla_policy_remind_ck, DROP COLUMN max_reminders, DROP COLUMN remind_every_minutes;
