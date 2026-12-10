-- Up Migration
-- Phase 4: Case Workflow, complete.
--
--   app_user.profile     employee attributes from SSO (employee id, department, branch, job title)
--                        that forms auto-fill read-only (brief section 6.1)
--   workflow_case        gains the module's own state; case_type_id is dropped (approved decision 1:
--                        the service version already pins form and workflow; per-type settings live
--                        in service_version.type_settings)
--   case_task            one row per approval stage occurrence (brief section 5.1)
--   case_fulfilment      fulfilment child tasks created when a request is approved (approved decision 2)

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Employee profile from SSO
-- ---------------------------------------------------------------------------
ALTER TABLE app.app_user ADD COLUMN profile jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Known keys only, short string values.
CREATE OR REPLACE FUNCTION app.is_valid_profile(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_typeof(p) = 'object'
     AND NOT EXISTS (SELECT 1 FROM jsonb_each(p) AS e(k, v)
                      WHERE k NOT IN ('employeeId', 'department', 'branch', 'jobTitle')
                         OR jsonb_typeof(v) <> 'string' OR length(v #>> '{}') > 200);
$$;
ALTER TABLE app.app_user ADD CONSTRAINT app_user_profile_ck CHECK (app.is_valid_profile(profile));

-- Refreshes the profile of the user behind a verified token (called with the token's
-- profile claims after provision_principal). Keys absent from p_profile are kept.
CREATE OR REPLACE FUNCTION app.provision_profile(p_issuer text, p_external_id text, p_profile jsonb)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_tenant uuid;
  v_clean  jsonb;
BEGIN
  SELECT i.tenant_id INTO v_tenant FROM app.tenant_idp i JOIN app.tenant t ON t.id = i.tenant_id
   WHERE i.issuer = p_issuer AND i.active AND t.status = 'active';
  IF NOT FOUND OR p_profile IS NULL OR jsonb_typeof(p_profile) <> 'object' THEN RETURN; END IF;
  SELECT coalesce(jsonb_object_agg(k, to_jsonb(left(v #>> '{}', 200))), '{}'::jsonb) INTO v_clean
    FROM jsonb_each(p_profile) AS e(k, v)
   WHERE k IN ('employeeId', 'department', 'branch', 'jobTitle') AND jsonb_typeof(v) = 'string' AND btrim(v #>> '{}') <> '';
  UPDATE app.app_user SET profile = profile || v_clean
   WHERE tenant_id = v_tenant AND external_id = p_external_id AND active AND NOT is_system
     AND profile || v_clean IS DISTINCT FROM profile;
END
$$;
REVOKE ALL ON FUNCTION app.provision_profile(text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.provision_profile(text, text, jsonb) TO app_rw;

-- ---------------------------------------------------------------------------
-- workflow_case: own states, no case_type
-- ---------------------------------------------------------------------------
ALTER TABLE app.workflow_case DROP COLUMN case_type_id;
-- The module's own state (app_registry 'cw' default_states), mapped to task.state by the module.
ALTER TABLE app.workflow_case ADD COLUMN case_state text NOT NULL DEFAULT 'draft';
ALTER TABLE app.workflow_case ADD CONSTRAINT workflow_case_state_ck
  CHECK (case_state IN ('draft', 'awaiting_approval', 'returned', 'fulfilment', 'closed', 'cancelled'));
-- Backfill rows created in Phase 2 (few; one statement is fine at this size).
UPDATE app.workflow_case c SET case_state = CASE
    WHEN c.outcome = 'cancelled' THEN 'cancelled'
    WHEN c.outcome IS NOT NULL THEN 'closed'
    WHEN t.state = 'draft' THEN 'draft'
    ELSE 'awaiting_approval' END
  FROM app.task t WHERE t.tenant_id = c.tenant_id AND t.id = c.id;

-- ---------------------------------------------------------------------------
-- case_task: one row per stage occurrence (stage x round)
-- ---------------------------------------------------------------------------
CREATE TABLE app.case_task (
  id            uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id     uuid        NOT NULL,
  case_id       uuid        NOT NULL,
  -- The approval engine's step this row mirrors (one row per step).
  step_id       uuid        NOT NULL,
  stage_key     text        NOT NULL,
  stage_name    text        NOT NULL,
  round         integer     NOT NULL,
  -- Approvers of the stage (snapshot plus escalation / reassignment).
  assignees     uuid[]      NOT NULL,
  opened_at     timestamptz NOT NULL,
  -- NULL while the stage is open.
  decision      text,
  -- NULL while open, and for stages closed without a person (cancelled by the requester).
  decided_by    uuid,
  -- The approver the decider acted for (delegation). NULL when acting as themselves.
  on_behalf_of  uuid,
  comment       text        NOT NULL DEFAULT '',
  -- NULL while open.
  decided_at    timestamptz,
  -- No due_at column: the stage deadline is read from the SLA engine's stage timer, the one source
  -- of truth (a pause moves the deadline; a copy here would go stale).
  version       integer     NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT case_task_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT case_task_step_uk UNIQUE (tenant_id, step_id),
  CONSTRAINT case_task_decision_ck CHECK (decision IS NULL OR decision IN ('approved', 'rejected', 'returned', 'cancelled')),
  CONSTRAINT case_task_decided_ck CHECK ((decision IS NULL) = (decided_at IS NULL)),
  CONSTRAINT case_task_round_ck CHECK (round >= 1),
  CONSTRAINT case_task_case_fk FOREIGN KEY (tenant_id, case_id) REFERENCES app.workflow_case (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT case_task_decided_by_fk FOREIGN KEY (tenant_id, decided_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT case_task_behalf_fk FOREIGN KEY (tenant_id, on_behalf_of) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
-- Request page: stages of a case in order.
CREATE INDEX case_task_case_idx ON app.case_task (tenant_id, case_id, opened_at);
CREATE TRIGGER case_task_timestamps BEFORE INSERT OR UPDATE ON app.case_task FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER case_task_version BEFORE UPDATE ON app.case_task FOR EACH ROW EXECUTE FUNCTION app.tg_version();
CREATE TRIGGER case_task_keys_immutable BEFORE UPDATE ON app.case_task
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id', 'case_id', 'step_id', 'stage_key', 'round', 'opened_at');
CREATE TRIGGER case_task_audit AFTER INSERT OR UPDATE OR DELETE ON app.case_task FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

ALTER TABLE app.case_task ENABLE ROW LEVEL SECURITY;
CREATE POLICY case_task_tenant_isolation ON app.case_task AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
-- Readable when the case's task is readable (task RLS decides); written only by the worker.
CREATE POLICY case_task_follows_task ON app.case_task FOR SELECT TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = case_task.tenant_id AND t.id = case_task.case_id));
CREATE POLICY case_task_worker_all ON app.case_task FOR ALL TO app_worker USING (true) WITH CHECK (true);
GRANT SELECT ON app.case_task TO app_rw, app_ro;
GRANT SELECT, INSERT, UPDATE ON app.case_task TO app_worker;

-- ---------------------------------------------------------------------------
-- case_fulfilment: child tasks of an approved request
-- ---------------------------------------------------------------------------
CREATE TABLE app.case_fulfilment (
  tenant_id       uuid        NOT NULL,
  id              uuid        NOT NULL,
  sys_class_name  text        NOT NULL DEFAULT 'case_fulfilment',
  -- The approved request (also task.parent_id; kept here for the FK to workflow_case).
  case_id         uuid        NOT NULL,
  -- Key of the fulfilment item in the service settings; unique per case (idempotent creation).
  item_key        text        NOT NULL,
  instructions    text        NOT NULL DEFAULT '',
  -- NULL while open; 'done' or 'not_done' when completed.
  outcome         text,
  note            text        NOT NULL DEFAULT '',
  -- NULL while open.
  completed_by    uuid,
  version         integer     NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT case_fulfilment_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT case_fulfilment_class_ck CHECK (sys_class_name = 'case_fulfilment'),
  CONSTRAINT case_fulfilment_item_uk UNIQUE (tenant_id, case_id, item_key),
  CONSTRAINT case_fulfilment_outcome_ck CHECK (outcome IS NULL OR outcome IN ('done', 'not_done')),
  CONSTRAINT case_fulfilment_completed_ck CHECK ((outcome IS NULL) = (completed_by IS NULL)),
  CONSTRAINT case_fulfilment_task_fk FOREIGN KEY (tenant_id, id, sys_class_name)
    REFERENCES app.task (tenant_id, id, sys_class_name) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT case_fulfilment_case_fk FOREIGN KEY (tenant_id, case_id) REFERENCES app.workflow_case (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT case_fulfilment_completed_by_fk FOREIGN KEY (tenant_id, completed_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
-- Closing the parent: are all fulfilment tasks of a case done?
CREATE INDEX case_fulfilment_case_idx ON app.case_fulfilment (tenant_id, case_id);
SELECT app.register_extension_table('app.case_fulfilment'::regclass);
INSERT INTO app.class_registry (sys_class_name, app_code, label, number_prefix, extension_table)
VALUES ('case_fulfilment', 'cw', 'Fulfilment task', 'FUL', 'app.case_fulfilment'::regclass);

-- Down Migration
DELETE FROM app.class_registry WHERE sys_class_name = 'case_fulfilment';
DROP TABLE IF EXISTS app.case_fulfilment;
DROP TABLE IF EXISTS app.case_task;
ALTER TABLE app.workflow_case DROP CONSTRAINT IF EXISTS workflow_case_state_ck;
ALTER TABLE app.workflow_case DROP COLUMN IF EXISTS case_state;
ALTER TABLE app.workflow_case ADD COLUMN IF NOT EXISTS case_type_id uuid;
DROP FUNCTION IF EXISTS app.provision_profile(text, text, jsonb);
ALTER TABLE app.app_user DROP CONSTRAINT IF EXISTS app_user_profile_ck;
ALTER TABLE app.app_user DROP COLUMN IF EXISTS profile;
DROP FUNCTION IF EXISTS app.is_valid_profile(jsonb);
