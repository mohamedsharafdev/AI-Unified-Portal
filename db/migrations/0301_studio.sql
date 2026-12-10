-- Up Migration
-- Phase 3: Development Studio core.
--
--   app_registry            the applications (systems) the Studio serves; platform-wide, changed by migrations
--   studio_role             design-time roles (lookup): admin, designer, publisher, auditor
--   studio_role_assignment  time-limited design permissions, scoped to an app or a service
--   studio_change_request   a reviewed package of draft definitions (maker-checker unit)
--   studio_change_item      the draft versions in a change request
--   studio_audit            append-only log of every Studio action
--
-- Design-time roles are separate from run-time roles: they live in their own
-- tables, are always time-limited, and reach the request context only as
-- 'studio.<role>' markers (resolve_principal below). The marker says "holds this
-- role somewhere"; the exact app/service scope is checked by the Studio for
-- every action (app.studio_has_role). Definition tables accept writes from
-- studio authors as well as platform.catalog_admin (defence in depth).

SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Application registry
-- ---------------------------------------------------------------------------
CREATE TABLE app.app_registry (
  code            text        NOT NULL,
  name            text        NOT NULL,
  -- Arabic display name; NULL while the app is offered in English only.
  name_ar         text,
  description     text        NOT NULL DEFAULT '',
  -- The app's own states and the shared task state each maps to:
  -- [{"code": "awaiting_approval", "label": "Awaiting approval", "sharedState": "open"}]
  default_states  jsonb       NOT NULL DEFAULT '[]'::jsonb,
  active          boolean     NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_registry_pkey PRIMARY KEY (code),
  CONSTRAINT app_registry_code_ck CHECK (code ~ '^[a-z][a-z0-9_]{1,30}$'),
  CONSTRAINT app_registry_name_ck CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  CONSTRAINT app_registry_states_ck CHECK (jsonb_typeof(default_states) = 'array')
);
CREATE TRIGGER app_registry_timestamps BEFORE INSERT OR UPDATE ON app.app_registry
  FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER app_registry_keys_immutable BEFORE UPDATE ON app.app_registry
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('code');
GRANT SELECT ON app.app_registry TO app_rw, app_worker, app_ro;

INSERT INTO app.app_registry (code, name, name_ar, description, default_states) VALUES
  ('cw', 'Case Workflow', 'سير عمل الطلبات', 'Form and approval-flow requests (job change, quotations, ...).',
   '[{"code": "draft", "label": "Draft", "sharedState": "draft"},
     {"code": "awaiting_approval", "label": "Awaiting approval", "sharedState": "open"},
     {"code": "returned", "label": "Returned to requester", "sharedState": "open"},
     {"code": "fulfilment", "label": "In fulfilment", "sharedState": "in_progress"},
     {"code": "closed", "label": "Closed", "sharedState": "closed"},
     {"code": "cancelled", "label": "Cancelled", "sharedState": "cancelled"}]');

-- Every task class belongs to a registered application.
ALTER TABLE app.class_registry ADD CONSTRAINT class_registry_app_fk
  FOREIGN KEY (app_code) REFERENCES app.app_registry (code) ON DELETE RESTRICT NOT VALID;
ALTER TABLE app.class_registry VALIDATE CONSTRAINT class_registry_app_fk;

-- Everything designed carries its app. NULL: created through the platform admin
-- API outside the Studio (seed scripts, tests); such definitions are managed in
-- the Studio only by tenant-wide Studio admins.
ALTER TABLE app.form_definition ADD COLUMN app_code text;
ALTER TABLE app.form_definition ADD CONSTRAINT form_definition_app_fk FOREIGN KEY (app_code) REFERENCES app.app_registry (code) ON DELETE RESTRICT;
ALTER TABLE app.approval_definition ADD COLUMN app_code text;
ALTER TABLE app.approval_definition ADD CONSTRAINT approval_definition_app_fk FOREIGN KEY (app_code) REFERENCES app.app_registry (code) ON DELETE RESTRICT;

-- Per-type service settings (approved decision 1, Phase 3/4): validated by the
-- task type's handler in code (an extension point), versioned and frozen with
-- the service version. Case Workflow keeps its fulfilment tasks here.
ALTER TABLE app.service_version ADD COLUMN type_settings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE app.service_version ADD CONSTRAINT service_version_type_settings_ck CHECK (jsonb_typeof(type_settings) = 'object');

-- ---------------------------------------------------------------------------
-- Studio roles
-- ---------------------------------------------------------------------------
CREATE TABLE app.studio_role (
  code         text     NOT NULL,
  label        text     NOT NULL,
  description  text     NOT NULL,
  sort_order   smallint NOT NULL,
  CONSTRAINT studio_role_pkey PRIMARY KEY (code),
  CONSTRAINT studio_role_code_ck CHECK (code ~ '^[a-z_]{3,30}$')
);
INSERT INTO app.studio_role (code, label, description, sort_order) VALUES
  ('admin',     'Studio Admin',     'Grants Studio roles, sees everything, rolls back.', 10),
  ('designer',  'Service Designer', 'Creates and edits drafts; cannot publish.',          20),
  ('publisher', 'Publisher',        'Reviews and publishes change requests of others.',   30),
  ('auditor',   'Auditor',          'Reads definitions, change requests and the Studio audit log.', 40);
GRANT SELECT ON app.studio_role TO app_rw, app_worker, app_ro;

CREATE TABLE app.studio_role_assignment (
  id            uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id     uuid        NOT NULL,
  role          text        NOT NULL,
  -- Exactly one of user_id / group_id is set (CHECK below).
  user_id       uuid,
  group_id      uuid,
  -- NULL: every app (tenant-wide). Set: this app only.
  app_code      text,
  -- NULL: the whole app. Set: one service of the app (needs app_code).
  service_code  text,
  -- Design permissions are always time-limited (at most a year).
  valid         tstzrange   NOT NULL,
  reason        text        NOT NULL DEFAULT '',
  -- NULL for grants made by operations when the tenant is set up (no Studio user exists yet).
  granted_by    uuid,
  -- NULL while not revoked.
  revoked_at    timestamptz,
  -- NULL while not revoked.
  revoked_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT studio_role_assignment_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT studio_role_assignment_target_ck CHECK ((user_id IS NULL) <> (group_id IS NULL)),
  CONSTRAINT studio_role_assignment_scope_ck CHECK (service_code IS NULL OR app_code IS NOT NULL),
  CONSTRAINT studio_role_assignment_range_ck CHECK (NOT isempty(valid) AND NOT lower_inf(valid) AND NOT upper_inf(valid)
                                                    AND upper(valid) - lower(valid) <= interval '366 days'),
  CONSTRAINT studio_role_assignment_revoked_ck CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  CONSTRAINT studio_role_assignment_self_ck CHECK (granted_by IS NULL OR user_id IS NULL OR granted_by <> user_id),
  CONSTRAINT studio_role_assignment_role_fk FOREIGN KEY (role) REFERENCES app.studio_role (code) ON DELETE RESTRICT,
  CONSTRAINT studio_role_assignment_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT studio_role_assignment_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT studio_role_assignment_group_fk FOREIGN KEY (tenant_id, group_id) REFERENCES app.app_group (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT studio_role_assignment_app_fk FOREIGN KEY (app_code) REFERENCES app.app_registry (code) ON DELETE RESTRICT,
  CONSTRAINT studio_role_assignment_granted_by_fk FOREIGN KEY (tenant_id, granted_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT studio_role_assignment_revoked_by_fk FOREIGN KEY (tenant_id, revoked_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
-- Principal resolution and scope checks: active grants of a user.
CREATE INDEX studio_role_assignment_user_idx ON app.studio_role_assignment (tenant_id, user_id) WHERE revoked_at IS NULL AND user_id IS NOT NULL;
CREATE INDEX studio_role_assignment_group_idx ON app.studio_role_assignment (tenant_id, group_id) WHERE revoked_at IS NULL AND group_id IS NOT NULL;
CREATE TRIGGER studio_role_assignment_immutable BEFORE UPDATE ON app.studio_role_assignment
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id', 'role', 'user_id', 'group_id', 'app_code', 'service_code', 'valid', 'granted_by', 'created_at');
CREATE TRIGGER studio_role_assignment_audit AFTER INSERT OR UPDATE OR DELETE ON app.studio_role_assignment
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

-- Active studio grants of a user (directly or through a group) at a time.
CREATE OR REPLACE FUNCTION app.studio_grants(p_tenant uuid, p_user uuid, p_at timestamptz)
RETURNS TABLE (role text, app_code text, service_code text, valid_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT a.role, a.app_code, a.service_code, upper(a.valid)
    FROM app.studio_role_assignment a
   WHERE a.tenant_id = p_tenant AND a.revoked_at IS NULL AND a.valid @> p_at
     AND (a.user_id = p_user
          OR a.group_id IN (SELECT m.group_id FROM app.app_group_member m JOIN app.app_group g ON g.tenant_id = m.tenant_id AND g.id = m.group_id
                             WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND g.active));
$$;

-- Does the current user hold p_role for this app / service right now? Studio admins hold every role
-- except auditor's read-only duty, which admins also have. A tenant-wide grant (app NULL) covers every app;
-- an app grant covers every service of the app.
CREATE OR REPLACE FUNCTION app.studio_has_role(p_role text, p_app text, p_service text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.studio_grants(app.ctx_tenant(), app.ctx_user(), now()) g
     WHERE (g.role = p_role OR g.role = 'admin')
       AND (g.app_code IS NULL OR g.app_code = p_app)
       AND (g.service_code IS NULL OR g.service_code = p_service));
$$;
REVOKE ALL ON FUNCTION app.studio_grants(uuid, uuid, timestamptz), app.studio_has_role(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.studio_grants(uuid, uuid, timestamptz), app.studio_has_role(text, text, text) TO app_rw, app_ro;

-- The principal carries 'studio.<role>' markers for active grants (scope is checked per action).
CREATE OR REPLACE FUNCTION app.resolve_principal(p_tenant_id uuid, p_external_id text)
RETURNS TABLE (user_id uuid, company_ids uuid[], group_ids uuid[], roles text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT u.id,
         coalesce((SELECT array_agg(uc.company_id ORDER BY uc.company_id)
                     FROM app.app_user_company uc JOIN app.company c ON c.tenant_id = uc.tenant_id AND c.id = uc.company_id
                    WHERE uc.tenant_id = u.tenant_id AND uc.user_id = u.id AND c.active), '{}'),
         coalesce((SELECT array_agg(m.group_id ORDER BY m.group_id)
                     FROM app.app_group_member m JOIN app.app_group g ON g.tenant_id = m.tenant_id AND g.id = m.group_id
                    WHERE m.tenant_id = u.tenant_id AND m.user_id = u.id AND g.active), '{}'),
         coalesce((SELECT array_agg(DISTINCT x.role ORDER BY x.role) FROM (
                     SELECT r.role
                       FROM app.app_role_grant r
                      WHERE r.tenant_id = u.tenant_id
                        AND (r.user_id = u.id
                             OR r.group_id IN (SELECT m.group_id FROM app.app_group_member m
                                                WHERE m.tenant_id = u.tenant_id AND m.user_id = u.id))
                     UNION ALL
                     SELECT 'studio.' || s.role FROM app.studio_grants(u.tenant_id, u.id, now()) s) x), '{}')
    FROM app.app_user u
   WHERE u.tenant_id = p_tenant_id AND u.external_id = p_external_id AND u.active AND NOT u.is_system;
$$;

-- ---------------------------------------------------------------------------
-- Change requests (maker-checker unit) and items
-- ---------------------------------------------------------------------------
CREATE TABLE app.studio_change_request (
  id              uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id       uuid        NOT NULL,
  app_code        text        NOT NULL,
  title           text        NOT NULL,
  description     text        NOT NULL DEFAULT '',
  status          text        NOT NULL DEFAULT 'draft',
  -- 'studio' (designed in the Studio), 'import' (package from another environment) or 'rollback'.
  origin          text        NOT NULL DEFAULT 'studio',
  created_by      uuid        NOT NULL,
  -- Last automatic validation result: {"ok": bool, "issues": [...], "at": timestamptz}. NULL before the first run.
  validation      jsonb,
  -- Last test run result. NULL before the first run.
  test_run        jsonb,
  -- NULL until submitted for review.
  submitted_at    timestamptz,
  -- NULL until a publisher publishes or rejects it.
  reviewed_by     uuid,
  reviewed_at     timestamptz,
  review_comment  text        NOT NULL DEFAULT '',
  version         integer     NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT studio_change_request_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT studio_change_request_status_ck CHECK (status IN ('draft', 'in_review', 'published', 'rejected', 'withdrawn')),
  CONSTRAINT studio_change_request_origin_ck CHECK (origin IN ('studio', 'import', 'rollback')),
  CONSTRAINT studio_change_request_title_ck CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  CONSTRAINT studio_change_request_review_ck CHECK ((status IN ('published', 'rejected')) = (reviewed_by IS NOT NULL)
                                                    AND (reviewed_by IS NULL) = (reviewed_at IS NULL)),
  CONSTRAINT studio_change_request_submitted_ck CHECK (status = 'draft' OR status = 'withdrawn' OR submitted_at IS NOT NULL),
  -- Maker-checker: the author of a change request never reviews it.
  CONSTRAINT studio_change_request_maker_checker_ck CHECK (reviewed_by IS NULL OR reviewed_by <> created_by),
  CONSTRAINT studio_change_request_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT studio_change_request_app_fk FOREIGN KEY (app_code) REFERENCES app.app_registry (code) ON DELETE RESTRICT,
  CONSTRAINT studio_change_request_created_by_fk FOREIGN KEY (tenant_id, created_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT studio_change_request_reviewed_by_fk FOREIGN KEY (tenant_id, reviewed_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
-- Studio home: change requests of an app, newest first, by status.
CREATE INDEX studio_change_request_app_idx ON app.studio_change_request (tenant_id, app_code, status, created_at DESC);
CREATE TRIGGER studio_change_request_timestamps BEFORE INSERT OR UPDATE ON app.studio_change_request
  FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER studio_change_request_version BEFORE UPDATE ON app.studio_change_request
  FOR EACH ROW EXECUTE FUNCTION app.tg_version();
CREATE TRIGGER studio_change_request_immutable BEFORE UPDATE ON app.studio_change_request
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id', 'app_code', 'origin', 'created_by', 'created_at');
CREATE TRIGGER studio_change_request_audit AFTER INSERT OR UPDATE OR DELETE ON app.studio_change_request
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

-- Status changes allowed: draft -> in_review | withdrawn; in_review -> draft (pulled back) | published | rejected;
-- rejected -> draft (reworked). published and withdrawn are final.
CREATE OR REPLACE FUNCTION app.tg_studio_change_request_status() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('in_review', 'withdrawn'))
    OR (OLD.status = 'in_review' AND NEW.status IN ('draft', 'published', 'rejected'))
    OR (OLD.status = 'rejected' AND NEW.status IN ('draft', 'withdrawn'))) THEN
    RAISE EXCEPTION 'change request cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = '23514', CONSTRAINT = 'studio_change_request_transition';
  END IF;
  IF OLD.status IN ('published', 'withdrawn') THEN
    RAISE EXCEPTION 'change request is %', OLD.status USING ERRCODE = '23514', CONSTRAINT = 'studio_change_request_final';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER studio_change_request_status BEFORE UPDATE ON app.studio_change_request
  FOR EACH ROW EXECUTE FUNCTION app.tg_studio_change_request_status();

CREATE TABLE app.studio_change_item (
  tenant_id        uuid        NOT NULL,
  change_id        uuid        NOT NULL,
  kind             text        NOT NULL,
  version_id       uuid        NOT NULL,
  -- Stable code of the definition (moves between environments).
  definition_code  text        NOT NULL,
  -- Service items: what changes with the version but is not versioned itself
  -- ({"audience": [...], "active": bool}); applied when the change request is published.
  payload          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  added_by         uuid        NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT studio_change_item_pkey PRIMARY KEY (tenant_id, change_id, kind, version_id),
  -- A draft version belongs to one change request at most.
  CONSTRAINT studio_change_item_version_uk UNIQUE (tenant_id, kind, version_id),
  CONSTRAINT studio_change_item_kind_ck CHECK (kind IN ('form', 'approval', 'service')),
  CONSTRAINT studio_change_item_payload_ck CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT studio_change_item_change_fk FOREIGN KEY (tenant_id, change_id) REFERENCES app.studio_change_request (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT studio_change_item_added_by_fk FOREIGN KEY (tenant_id, added_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
CREATE TRIGGER studio_change_item_audit AFTER INSERT OR UPDATE OR DELETE ON app.studio_change_item
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'change_id', 'kind', 'version_id');

-- ---------------------------------------------------------------------------
-- Studio audit: append-only
-- ---------------------------------------------------------------------------
CREATE TABLE app.studio_audit (
  id           uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id    uuid        NOT NULL,
  at           timestamptz NOT NULL DEFAULT now(),
  actor_id     uuid        NOT NULL,
  action       text        NOT NULL,
  -- NULL for tenant-wide actions (role grants without an app).
  app_code     text,
  -- NULL when the action is not about a change request.
  change_id    uuid,
  -- NULL when the action is not about one definition.
  entity_kind  text,
  entity_code  text,
  detail       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT studio_audit_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT studio_audit_action_ck CHECK (action ~ '^[a-z_]{3,40}$'),
  CONSTRAINT studio_audit_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT studio_audit_actor_fk FOREIGN KEY (tenant_id, actor_id) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
-- Audit screen: newest first, optionally per app.
CREATE INDEX studio_audit_at_idx ON app.studio_audit (tenant_id, at DESC, id DESC);
CREATE INDEX studio_audit_change_idx ON app.studio_audit (tenant_id, change_id) WHERE change_id IS NOT NULL;
CREATE TRIGGER studio_audit_no_update BEFORE UPDATE OR DELETE ON app.studio_audit
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_immutable();
CREATE TRIGGER studio_audit_no_truncate BEFORE TRUNCATE ON app.studio_audit
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_immutable();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.ctx_is_studio_member() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  SELECT app.ctx_has_role('studio.admin') OR app.ctx_has_role('studio.designer')
      OR app.ctx_has_role('studio.publisher') OR app.ctx_has_role('studio.auditor');
$$;
CREATE OR REPLACE FUNCTION app.ctx_is_studio_author() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  SELECT app.ctx_has_role('studio.admin') OR app.ctx_has_role('studio.designer') OR app.ctx_has_role('studio.publisher');
$$;
GRANT EXECUTE ON FUNCTION app.ctx_is_studio_member(), app.ctx_is_studio_author() TO app_rw, app_worker, app_ro;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['studio_role_assignment', 'studio_change_request', 'studio_change_item', 'studio_audit'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                   t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO app_rw, app_ro USING ((SELECT app.ctx_is_studio_member()))', t || '_member_read', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_rw, app_ro', t);
  END LOOP;
  -- Studio authors write drafts and items; role grants are made by Studio admins only.
  FOREACH t IN ARRAY ARRAY['studio_change_request', 'studio_change_item'] LOOP
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw
                     USING ((SELECT app.ctx_is_studio_author())) WITH CHECK ((SELECT app.ctx_is_studio_author()))$p$, t || '_author_write', t);
    EXECUTE format('GRANT INSERT, UPDATE, DELETE ON app.%I TO app_rw', t);
  END LOOP;
  -- Definitions: studio authors may write them as well as catalog admins.
  FOREACH t IN ARRAY ARRAY['form_definition', 'form_version', 'service', 'service_version', 'service_audience',
                           'approval_definition', 'approval_definition_version'] LOOP
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw
                     USING ((SELECT app.ctx_is_studio_author())) WITH CHECK ((SELECT app.ctx_is_studio_author()))$p$, t || '_studio_write', t);
  END LOOP;
END
$$;
-- A user's own grants are readable without any Studio role (to show "you have no Studio access").
CREATE POLICY studio_role_assignment_own_read ON app.studio_role_assignment FOR SELECT TO app_rw
  USING (user_id = (SELECT app.ctx_user()));
CREATE POLICY studio_role_assignment_admin_write ON app.studio_role_assignment FOR ALL TO app_rw
  USING ((SELECT app.ctx_has_role('studio.admin'))) WITH CHECK ((SELECT app.ctx_has_role('studio.admin')));
GRANT INSERT, UPDATE ON app.studio_role_assignment TO app_rw;
GRANT INSERT, UPDATE ON app.studio_role_assignment TO app_worker;
CREATE POLICY studio_role_assignment_provision ON app.studio_role_assignment FOR ALL TO app_worker USING (true) WITH CHECK (true);
-- Every Studio member writes audit rows for their own actions; nobody updates or deletes them.
CREATE POLICY studio_audit_own_insert ON app.studio_audit FOR INSERT TO app_rw
  WITH CHECK (actor_id = (SELECT app.ctx_user()) AND (SELECT app.ctx_is_studio_member()));
GRANT INSERT ON app.studio_audit TO app_rw;

-- Down Migration
DROP POLICY IF EXISTS approval_definition_version_studio_write ON app.approval_definition_version;
DROP POLICY IF EXISTS approval_definition_studio_write ON app.approval_definition;
DROP POLICY IF EXISTS service_audience_studio_write ON app.service_audience;
DROP POLICY IF EXISTS service_version_studio_write ON app.service_version;
DROP POLICY IF EXISTS service_studio_write ON app.service;
DROP POLICY IF EXISTS form_version_studio_write ON app.form_version;
DROP POLICY IF EXISTS form_definition_studio_write ON app.form_definition;
DROP TABLE IF EXISTS app.studio_audit;
DROP TABLE IF EXISTS app.studio_change_item;
DROP TABLE IF EXISTS app.studio_change_request;
DROP FUNCTION IF EXISTS app.tg_studio_change_request_status();
CREATE OR REPLACE FUNCTION app.resolve_principal(p_tenant_id uuid, p_external_id text)
RETURNS TABLE (user_id uuid, company_ids uuid[], group_ids uuid[], roles text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT u.id,
         coalesce((SELECT array_agg(uc.company_id ORDER BY uc.company_id)
                     FROM app.app_user_company uc JOIN app.company c ON c.tenant_id = uc.tenant_id AND c.id = uc.company_id
                    WHERE uc.tenant_id = u.tenant_id AND uc.user_id = u.id AND c.active), '{}'),
         coalesce((SELECT array_agg(m.group_id ORDER BY m.group_id)
                     FROM app.app_group_member m JOIN app.app_group g ON g.tenant_id = m.tenant_id AND g.id = m.group_id
                    WHERE m.tenant_id = u.tenant_id AND m.user_id = u.id AND g.active), '{}'),
         coalesce((SELECT array_agg(DISTINCT r.role ORDER BY r.role)
                     FROM app.app_role_grant r
                    WHERE r.tenant_id = u.tenant_id
                      AND (r.user_id = u.id
                           OR r.group_id IN (SELECT m.group_id FROM app.app_group_member m
                                              WHERE m.tenant_id = u.tenant_id AND m.user_id = u.id))), '{}')
    FROM app.app_user u
   WHERE u.tenant_id = p_tenant_id AND u.external_id = p_external_id AND u.active AND NOT u.is_system;
$$;
DROP FUNCTION IF EXISTS app.studio_has_role(text, text, text);
DROP FUNCTION IF EXISTS app.studio_grants(uuid, uuid, timestamptz);
DROP TABLE IF EXISTS app.studio_role_assignment;
DROP FUNCTION IF EXISTS app.ctx_is_studio_author();
DROP FUNCTION IF EXISTS app.ctx_is_studio_member();
DROP TABLE IF EXISTS app.studio_role;
ALTER TABLE app.service_version DROP CONSTRAINT IF EXISTS service_version_type_settings_ck;
ALTER TABLE app.service_version DROP COLUMN IF EXISTS type_settings;
ALTER TABLE app.approval_definition DROP COLUMN IF EXISTS app_code;
ALTER TABLE app.form_definition DROP COLUMN IF EXISTS app_code;
ALTER TABLE app.class_registry DROP CONSTRAINT IF EXISTS class_registry_app_fk;
DROP TABLE IF EXISTS app.app_registry;
