-- Up Migration
-- Phase 1 foundation for the engines: per-tenant class configuration, user
-- attributes the engines need, and the shared guard for versioned definitions.

SET LOCAL lock_timeout = '5s';

-- Manager (for "manager of requester" approver rules) and preferred locale
-- (notification language). Both nullable-free or justified:
--   manager_id: NULL for users without a manager in the IdP (top of the tree).
ALTER TABLE app.app_user ADD COLUMN manager_id uuid;
ALTER TABLE app.app_user ADD COLUMN locale text NOT NULL DEFAULT 'en';
ALTER TABLE app.app_user ADD CONSTRAINT app_user_locale_ck CHECK (locale ~ '^[a-z]{2}(-[A-Z]{2})?$');
ALTER TABLE app.app_user ADD CONSTRAINT app_user_manager_fk
  FOREIGN KEY (tenant_id, manager_id) REFERENCES app.app_user (tenant_id, id) ON DELETE SET NULL (manager_id);
ALTER TABLE app.app_user ADD CONSTRAINT app_user_manager_self_ck CHECK (manager_id IS DISTINCT FROM id);

-- Per-tenant binding of a task class to the engines (brief: class_registry maps
-- each class to its approval flow, SLA matrix and notification templates; the
-- platform-wide part lives in class_registry, the tenant part here).
CREATE TABLE app.class_config (
  tenant_id        uuid        NOT NULL,
  sys_class_name   text        NOT NULL,
  -- Days a closed task is kept before purge. NULL = keep forever.
  retention_days   integer,
  -- System state -> shared task.state, e.g. {"awaiting_approval": "in_progress"}.
  state_map        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  sla_enabled            boolean NOT NULL DEFAULT true,
  notifications_enabled  boolean NOT NULL DEFAULT true,
  version          integer     NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT class_config_pkey PRIMARY KEY (tenant_id, sys_class_name),
  CONSTRAINT class_config_retention_ck CHECK (retention_days IS NULL OR retention_days >= 30),
  CONSTRAINT class_config_state_map_ck CHECK (jsonb_typeof(state_map) = 'object'),
  CONSTRAINT class_config_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT class_config_class_fk FOREIGN KEY (sys_class_name) REFERENCES app.class_registry (sys_class_name) ON DELETE RESTRICT
);

-- Every value of state_map must be a shared task state.
CREATE OR REPLACE FUNCTION app.tg_class_config_state_map() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
DECLARE
  bad text;
BEGIN
  SELECT v INTO bad FROM jsonb_each_text(NEW.state_map) AS e(k, v)
   WHERE NOT EXISTS (SELECT 1 FROM app.task_state s WHERE s.code = e.v) LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'state_map value % is not a shared task state', bad
      USING ERRCODE = '23514', CONSTRAINT = 'class_config_state_map_values';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER class_config_state_map BEFORE INSERT OR UPDATE ON app.class_config
  FOR EACH ROW EXECUTE FUNCTION app.tg_class_config_state_map();
CREATE TRIGGER class_config_timestamps BEFORE INSERT OR UPDATE ON app.class_config
  FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER class_config_version BEFORE UPDATE ON app.class_config
  FOR EACH ROW EXECUTE FUNCTION app.tg_version();
CREATE TRIGGER class_config_audit AFTER INSERT OR UPDATE OR DELETE ON app.class_config
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'sys_class_name');

ALTER TABLE app.class_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY class_config_tenant_isolation ON app.class_config AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY class_config_read ON app.class_config FOR SELECT TO app_rw, app_worker, app_ro USING (true);
CREATE POLICY class_config_admin_write ON app.class_config FOR ALL TO app_rw
  USING ((SELECT app.ctx_has_role('platform.class_admin')))
  WITH CHECK ((SELECT app.ctx_has_role('platform.class_admin')));
GRANT SELECT ON app.class_config TO app_rw, app_worker, app_ro;
GRANT INSERT, UPDATE ON app.class_config TO app_rw;

-- Shared guard for versioned definitions (forms, services, approval flows).
-- A published version is frozen: only status may change, and only to 'retired'.
-- Published and retired versions are never deleted ("deactivate, never delete").
CREATE OR REPLACE FUNCTION app.tg_definition_version_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION '% version % is % and cannot be deleted', TG_TABLE_NAME, OLD.id, OLD.status
        USING ERRCODE = '23514', CONSTRAINT = TG_TABLE_NAME || '_frozen';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'retired' THEN
    RAISE EXCEPTION '% version % is retired', TG_TABLE_NAME, OLD.id
      USING ERRCODE = '23514', CONSTRAINT = TG_TABLE_NAME || '_frozen';
  END IF;
  IF OLD.status = 'published' THEN
    IF NEW.status <> 'retired'
       OR (to_jsonb(NEW) - ARRAY['status', 'retired_at', 'updated_at', 'version'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'retired_at', 'updated_at', 'version']) THEN
      RAISE EXCEPTION '% version % is published and frozen; create a new version', TG_TABLE_NAME, OLD.id
        USING ERRCODE = '23514', CONSTRAINT = TG_TABLE_NAME || '_frozen';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- Down Migration
DROP FUNCTION IF EXISTS app.tg_definition_version_guard();
DROP TABLE IF EXISTS app.class_config;
DROP FUNCTION IF EXISTS app.tg_class_config_state_map();
ALTER TABLE app.app_user DROP CONSTRAINT IF EXISTS app_user_manager_self_ck;
ALTER TABLE app.app_user DROP CONSTRAINT IF EXISTS app_user_manager_fk;
ALTER TABLE app.app_user DROP CONSTRAINT IF EXISTS app_user_locale_ck;
ALTER TABLE app.app_user DROP COLUMN IF EXISTS locale;
ALTER TABLE app.app_user DROP COLUMN IF EXISTS manager_id;
