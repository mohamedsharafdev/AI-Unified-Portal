-- Up Migration
-- Case Workflow, first slice (Phase 2, decision 3 approved on 2026-12-08).
--
-- workflow_case is the brief's extension table for form + approval-flow
-- requests (section 5.1). Phase 2 needs only one behaviour from it: a request
-- closes when its approval ends. Phase 4 adds case_task, stages and fulfilment
-- on top of the same table; nothing here is temporary.
--
-- Columns follow the brief, with two additions, both explained below:
--   service_version_id  the catalog is versioned (Phase 1), so the exact
--                       version is kept; service_id is derived from it
--   outcome             how the approval ended, so "closed" can be told apart
--                       from "closed, rejected" without reading the engine

CREATE TABLE app.workflow_case (
  tenant_id            uuid        NOT NULL,
  id                   uuid        NOT NULL,
  sys_class_name       text        NOT NULL DEFAULT 'workflow_case',
  -- NULL until Phase 4 creates case_type; the FK is added then (same pattern as task.cmdb_ci_id).
  case_type_id         uuid,
  service_id           uuid        NOT NULL,
  service_version_id   uuid        NOT NULL,
  form_version_id      uuid        NOT NULL,
  -- NULL when the service has no approval flow.
  workflow_version_id  uuid,
  -- Key of the approval stage now open; NULL before the approval starts and after it ends.
  current_stage        text,
  form_data            jsonb       NOT NULL DEFAULT '{}'::jsonb,
  -- Frozen copy of the stages the approval engine resolved at submit; NULL until it starts
  -- (drafts, services without approval). Set once, never changed.
  approval_snapshot    jsonb,
  -- NULL while the approval runs or when there is none.
  outcome              text,
  version              integer     NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workflow_case_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT workflow_case_class_ck CHECK (sys_class_name = 'workflow_case'),
  CONSTRAINT workflow_case_outcome_ck CHECK (outcome IS NULL OR outcome IN ('approved', 'rejected', 'cancelled')),
  CONSTRAINT workflow_case_form_data_ck CHECK (jsonb_typeof(form_data) = 'object'),
  CONSTRAINT workflow_case_task_fk FOREIGN KEY (tenant_id, id, sys_class_name)
    REFERENCES app.task (tenant_id, id, sys_class_name) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT workflow_case_service_fk FOREIGN KEY (tenant_id, service_id)
    REFERENCES app.service (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT workflow_case_service_version_fk FOREIGN KEY (tenant_id, service_version_id)
    REFERENCES app.service_version (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT workflow_case_form_version_fk FOREIGN KEY (tenant_id, form_version_id)
    REFERENCES app.form_version (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT workflow_case_workflow_version_fk FOREIGN KEY (tenant_id, workflow_version_id)
    REFERENCES app.approval_definition_version (tenant_id, id) ON DELETE RESTRICT
);

-- service, form and workflow versions are always copied from the service version (callers cannot
-- make them disagree) and never change afterwards.
CREATE OR REPLACE FUNCTION app.tg_workflow_case_versions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  SELECT sv.service_id, sv.form_version_id, sv.approval_definition_version_id
    INTO STRICT NEW.service_id, NEW.form_version_id, NEW.workflow_version_id
    FROM app.service_version sv WHERE sv.tenant_id = NEW.tenant_id AND sv.id = NEW.service_version_id;
  IF TG_OP = 'UPDATE' AND OLD.approval_snapshot IS NOT NULL AND NEW.approval_snapshot IS DISTINCT FROM OLD.approval_snapshot THEN
    RAISE EXCEPTION 'approval_snapshot is frozen once set'
      USING ERRCODE = '23514', CONSTRAINT = 'workflow_case_snapshot_frozen';
  END IF;
  RETURN NEW;
END
$$;
GRANT EXECUTE ON FUNCTION app.tg_workflow_case_versions() TO app_rw, app_worker;
CREATE TRIGGER workflow_case_versions BEFORE INSERT OR UPDATE OF service_version_id, service_id, form_version_id, workflow_version_id, approval_snapshot
  ON app.workflow_case FOR EACH ROW EXECUTE FUNCTION app.tg_workflow_case_versions();
-- Named to fire before workflow_case_versions (triggers run in name order), so a change is refused, not silently reset.
CREATE TRIGGER workflow_case_frozen_versions BEFORE UPDATE ON app.workflow_case
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('service_id', 'service_version_id', 'form_version_id', 'workflow_version_id');

-- Index plan: lookups are by primary key (1:1 with task). Service usage reports
-- ("requests per service") use this index.
CREATE INDEX workflow_case_service_idx ON app.workflow_case (tenant_id, service_id);

SELECT app.register_extension_table('app.workflow_case'::regclass);
INSERT INTO app.class_registry (sys_class_name, app_code, label, number_prefix, extension_table)
VALUES ('workflow_case', 'cw', 'Request', 'REQ', 'app.workflow_case'::regclass);

-- Down Migration
DELETE FROM app.class_registry WHERE sys_class_name = 'workflow_case';
DROP TABLE IF EXISTS app.workflow_case;
DROP FUNCTION IF EXISTS app.tg_workflow_case_versions();
