-- Up Migration
-- SLA engine: business calendars, holidays, definitions, matrix, timers and pauses.
-- Timers live outside task so frequent timer updates never rewrite task rows.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.business_calendar (
  id             uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id      uuid        NOT NULL,
  code           text        NOT NULL,
  name           text        NOT NULL,
  timezone       text        NOT NULL,
  -- {"mon": [["08:00","16:00"]], "tue": [...], ...}; missing day = closed.
  working_hours  jsonb       NOT NULL,
  is_default     boolean     NOT NULL DEFAULT false,
  version        integer     NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_calendar_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT business_calendar_code_uk UNIQUE (tenant_id, code),
  CONSTRAINT business_calendar_hours_ck CHECK (jsonb_typeof(working_hours) = 'object'),
  CONSTRAINT business_calendar_tz_ck CHECK (timezone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$'),
  CONSTRAINT business_calendar_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX business_calendar_one_default_uk ON app.business_calendar (tenant_id) WHERE is_default;

CREATE TABLE app.calendar_holiday (
  tenant_id    uuid    NOT NULL,
  calendar_id  uuid    NOT NULL,
  day          date    NOT NULL,
  name         text    NOT NULL,
  CONSTRAINT calendar_holiday_pkey PRIMARY KEY (tenant_id, calendar_id, day),
  CONSTRAINT calendar_holiday_calendar_fk FOREIGN KEY (tenant_id, calendar_id) REFERENCES app.business_calendar (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE app.sla_definition (
  id               uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id        uuid        NOT NULL,
  code             text        NOT NULL,
  name             text        NOT NULL,
  target_minutes   integer     NOT NULL,
  warning_percent  smallint    NOT NULL DEFAULT 75,
  calendar_id      uuid        NOT NULL,
  -- Shared task states in which the timer pauses (e.g. on_hold).
  pause_states     text[]      NOT NULL DEFAULT '{on_hold}',
  active           boolean     NOT NULL DEFAULT true,
  version          integer     NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sla_definition_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT sla_definition_code_uk UNIQUE (tenant_id, code),
  CONSTRAINT sla_definition_target_ck CHECK (target_minutes BETWEEN 1 AND 525600),
  CONSTRAINT sla_definition_warning_ck CHECK (warning_percent BETWEEN 1 AND 99),
  CONSTRAINT sla_definition_calendar_fk FOREIGN KEY (tenant_id, calendar_id) REFERENCES app.business_calendar (tenant_id, id) ON DELETE RESTRICT
);

-- Matrix: which SLA applies to a task, by class, priority and company. NULL in
-- priority or company_id means "any"; the most specific matching rule wins.
CREATE TABLE app.sla_matrix_rule (
  id                 uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id          uuid        NOT NULL,
  sys_class_name     text        NOT NULL,
  -- NULL = any priority.
  priority           smallint,
  -- NULL = any company.
  company_id         uuid,
  sla_definition_id  uuid        NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sla_matrix_rule_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT sla_matrix_rule_uk UNIQUE NULLS NOT DISTINCT (tenant_id, sys_class_name, priority, company_id),
  CONSTRAINT sla_matrix_rule_class_fk FOREIGN KEY (sys_class_name) REFERENCES app.class_registry (sys_class_name) ON DELETE RESTRICT,
  CONSTRAINT sla_matrix_rule_priority_fk FOREIGN KEY (priority) REFERENCES app.task_priority (code) ON DELETE RESTRICT,
  CONSTRAINT sla_matrix_rule_company_fk FOREIGN KEY (tenant_id, company_id) REFERENCES app.company (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT sla_matrix_rule_sla_fk FOREIGN KEY (tenant_id, sla_definition_id) REFERENCES app.sla_definition (tenant_id, id) ON DELETE RESTRICT
);

-- One timer per task (scope 'task') or per approval step (scope 'stage').
CREATE TABLE app.task_sla (
  id                    uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id             uuid        NOT NULL,
  task_id               uuid        NOT NULL,
  scope                 text        NOT NULL,
  -- The approval step for scope 'stage'; NULL for scope 'task'.
  stage_ref             uuid,
  -- NULL when the target came from the approval definition (stage SLA without a matrix rule).
  sla_definition_id     uuid,
  calendar_id           uuid        NOT NULL,
  target_minutes        integer     NOT NULL,
  warning_percent       smallint    NOT NULL,
  state                 text        NOT NULL DEFAULT 'running',
  started_at            timestamptz NOT NULL,
  due_at                timestamptz NOT NULL,
  warning_at            timestamptz NOT NULL,
  -- Business seconds still available when paused; NULL while running.
  remaining_seconds     bigint,
  -- NULL until the event happens.
  paused_at             timestamptz,
  warned_at             timestamptz,
  breached_at           timestamptz,
  stopped_at            timestamptz,
  version               integer     NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_sla_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT task_sla_scope_ck CHECK ((scope = 'task' AND stage_ref IS NULL) OR (scope = 'stage' AND stage_ref IS NOT NULL)),
  CONSTRAINT task_sla_state_ck CHECK (state IN ('running', 'paused', 'met', 'cancelled')),
  CONSTRAINT task_sla_paused_ck CHECK ((state = 'paused') = (paused_at IS NOT NULL) AND (state = 'paused') = (remaining_seconds IS NOT NULL)),
  CONSTRAINT task_sla_stopped_ck CHECK ((state IN ('met', 'cancelled')) = (stopped_at IS NOT NULL)),
  CONSTRAINT task_sla_due_ck CHECK (warning_at <= due_at AND started_at <= due_at),
  CONSTRAINT task_sla_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT task_sla_def_fk FOREIGN KEY (tenant_id, sla_definition_id) REFERENCES app.sla_definition (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT task_sla_calendar_fk FOREIGN KEY (tenant_id, calendar_id) REFERENCES app.business_calendar (tenant_id, id) ON DELETE RESTRICT
);
-- One live task-level timer per task, one timer per stage step.
CREATE UNIQUE INDEX task_sla_task_scope_uk ON app.task_sla (tenant_id, task_id) WHERE scope = 'task' AND state IN ('running', 'paused');
CREATE UNIQUE INDEX task_sla_stage_uk ON app.task_sla (tenant_id, stage_ref) WHERE scope = 'stage';
CREATE INDEX task_sla_task_idx ON app.task_sla (tenant_id, task_id);
-- Scanner: running timers ordered by their next deadline (warning first, then due).
CREATE INDEX task_sla_scan_warning_idx ON app.task_sla (warning_at) WHERE state = 'running' AND warned_at IS NULL;
CREATE INDEX task_sla_scan_due_idx ON app.task_sla (due_at) WHERE state = 'running' AND breached_at IS NULL;

CREATE TABLE app.task_sla_pause (
  id           uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id    uuid        NOT NULL,
  task_sla_id  uuid        NOT NULL,
  paused_at    timestamptz NOT NULL,
  -- NULL while the pause is in progress.
  resumed_at   timestamptz,
  reason       text        NOT NULL,
  CONSTRAINT task_sla_pause_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT task_sla_pause_order_ck CHECK (resumed_at IS NULL OR resumed_at >= paused_at),
  CONSTRAINT task_sla_pause_sla_fk FOREIGN KEY (tenant_id, task_sla_id) REFERENCES app.task_sla (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX task_sla_pause_open_uk ON app.task_sla_pause (tenant_id, task_sla_id) WHERE resumed_at IS NULL;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['business_calendar', 'sla_definition', 'task_sla'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps()', t || '_timestamps', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_version()', t || '_version', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['business_calendar', 'sla_definition', 'sla_matrix_rule', 'task_sla', 'task_sla_pause'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_audit(''tenant_id'', ''id'')', t || '_audit', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['business_calendar', 'calendar_holiday', 'sla_definition', 'sla_matrix_rule', 'task_sla', 'task_sla_pause'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                   t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_worker_all', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_rw, app_ro', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON app.%I TO app_worker', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['business_calendar', 'calendar_holiday', 'sla_definition', 'sla_matrix_rule'] LOOP
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO app_rw, app_ro USING (true)', t || '_read', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw
                     USING ((SELECT app.ctx_has_role('platform.sla_admin'))) WITH CHECK ((SELECT app.ctx_has_role('platform.sla_admin')))$p$,
                   t || '_admin', t);
    EXECUTE format('GRANT INSERT, UPDATE, DELETE ON app.%I TO app_rw', t);
  END LOOP;
END
$$;
CREATE TRIGGER calendar_holiday_audit AFTER INSERT OR UPDATE OR DELETE ON app.calendar_holiday
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'calendar_id', 'day');

-- Timers follow task visibility.
CREATE POLICY task_sla_read ON app.task_sla FOR SELECT TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = task_sla.tenant_id AND t.id = task_sla.task_id));
CREATE POLICY task_sla_pause_read ON app.task_sla_pause FOR SELECT TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.task_sla s WHERE s.tenant_id = task_sla_pause.tenant_id AND s.id = task_sla_pause.task_sla_id));

-- Scanner: marks due warnings and breaches across all tenants and writes their
-- events in the same transaction. SKIP LOCKED lets several workers scan in
-- parallel without double-processing; each timer fires each event once.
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
GRANT EXECUTE ON FUNCTION app.sla_scan(integer) TO app_worker;

-- Down Migration
DROP FUNCTION IF EXISTS app.sla_scan(integer);
DROP TABLE IF EXISTS app.task_sla_pause;
DROP TABLE IF EXISTS app.task_sla;
DROP TABLE IF EXISTS app.sla_matrix_rule;
DROP TABLE IF EXISTS app.sla_definition;
DROP TABLE IF EXISTS app.calendar_holiday;
DROP TABLE IF EXISTS app.business_calendar;
