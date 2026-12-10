-- Up Migration
-- Phase 5: people and organisation, managed in the Studio.
--
--   org_unit              departments as a tree (parent, head), synced from the directory
--                         (Entra ID / AD) and correctable by hand; a manual value survives syncs
--   app_user              + org_unit_id, + sources of department and manager (directory | manual),
--                         + disabled_at / by / reason (active = false keeps them out of sign-in)
--   directory_sync_run    every directory sync: when, what changed, errors (admin dashboard)
--   access_review         a reviewer confirmed a person's access (who, when, decision)
--   department_head_of()  the approver behind the "department head" rule
--
-- Studio admins (tenant-wide) may change people, groups made in the portal and role grants
-- through the API (app_rw); groups that come from the directory stay read-only there. The
-- directory sync itself runs as app_worker (scheduled, or "Sync now" after the API checked
-- the caller is a people admin).

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.org_unit (
  id               uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id        uuid        NOT NULL,
  name             text        NOT NULL,
  name_ar          text,
  -- The department as the directory spells it (user.department); NULL for units made in the portal.
  directory_name   text,
  parent_id        uuid,
  parent_source    text        NOT NULL DEFAULT 'directory',
  head_user_id     uuid,
  head_source      text        NOT NULL DEFAULT 'directory',
  active           boolean     NOT NULL DEFAULT true,
  version          integer     NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_unit_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT org_unit_name_uk UNIQUE (tenant_id, name),
  CONSTRAINT org_unit_directory_uk UNIQUE (tenant_id, directory_name),
  CONSTRAINT org_unit_name_ck CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  CONSTRAINT org_unit_parent_source_ck CHECK (parent_source IN ('directory', 'manual')),
  CONSTRAINT org_unit_head_source_ck CHECK (head_source IN ('directory', 'manual')),
  CONSTRAINT org_unit_parent_self_ck CHECK (parent_id IS DISTINCT FROM id),
  CONSTRAINT org_unit_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT org_unit_parent_fk FOREIGN KEY (tenant_id, parent_id) REFERENCES app.org_unit (tenant_id, id) ON DELETE SET NULL (parent_id),
  CONSTRAINT org_unit_head_fk FOREIGN KEY (tenant_id, head_user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE SET NULL (head_user_id)
);
CREATE INDEX org_unit_parent_idx ON app.org_unit (tenant_id, parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX org_unit_head_idx ON app.org_unit (tenant_id, head_user_id) WHERE head_user_id IS NOT NULL;
CREATE TRIGGER org_unit_timestamps BEFORE INSERT OR UPDATE ON app.org_unit FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER org_unit_version BEFORE UPDATE ON app.org_unit FOR EACH ROW EXECUTE FUNCTION app.tg_version();
CREATE TRIGGER org_unit_audit AFTER INSERT OR UPDATE OR DELETE ON app.org_unit
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

-- The tree stays a tree: a unit cannot sit under one of its own descendants.
CREATE OR REPLACE FUNCTION app.tg_org_unit_no_cycle() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL AND EXISTS (
    WITH RECURSIVE up AS (
      SELECT u.id, u.parent_id, 1 AS depth FROM app.org_unit u WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.parent_id
      UNION ALL
      SELECT u.id, u.parent_id, up.depth + 1 FROM app.org_unit u JOIN up ON u.tenant_id = NEW.tenant_id AND u.id = up.parent_id
       WHERE up.depth < 100)
    SELECT 1 FROM up WHERE up.id = NEW.id) THEN
    RAISE EXCEPTION 'org unit % cannot be placed under its own descendant', NEW.id USING ERRCODE = '23514', CONSTRAINT = 'org_unit_cycle_ck';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER org_unit_no_cycle BEFORE INSERT OR UPDATE OF parent_id ON app.org_unit
  FOR EACH ROW EXECUTE FUNCTION app.tg_org_unit_no_cycle();

ALTER TABLE app.app_user
  ADD COLUMN org_unit_id         uuid,
  ADD COLUMN org_unit_source     text        NOT NULL DEFAULT 'directory',
  ADD COLUMN manager_source      text        NOT NULL DEFAULT 'directory',
  ADD COLUMN directory_synced_at timestamptz,
  ADD COLUMN disabled_at         timestamptz,
  ADD COLUMN disabled_by         uuid,
  ADD COLUMN disabled_reason     text        NOT NULL DEFAULT '',
  ADD CONSTRAINT app_user_org_unit_fk FOREIGN KEY (tenant_id, org_unit_id) REFERENCES app.org_unit (tenant_id, id) ON DELETE SET NULL (org_unit_id),
  ADD CONSTRAINT app_user_disabled_by_fk FOREIGN KEY (tenant_id, disabled_by) REFERENCES app.app_user (tenant_id, id) ON DELETE SET NULL (disabled_by),
  ADD CONSTRAINT app_user_org_unit_source_ck CHECK (org_unit_source IN ('directory', 'manual')),
  ADD CONSTRAINT app_user_manager_source_ck CHECK (manager_source IN ('directory', 'manual')),
  ADD CONSTRAINT app_user_disabled_ck CHECK ((disabled_at IS NULL) OR NOT active),
  ADD CONSTRAINT app_user_disabled_reason_ck CHECK (length(disabled_reason) <= 500);
CREATE INDEX app_user_org_unit_idx ON app.app_user (tenant_id, org_unit_id) WHERE org_unit_id IS NOT NULL;
CREATE INDEX app_user_manager_idx ON app.app_user (tenant_id, manager_id) WHERE manager_id IS NOT NULL;

-- A department corrected by hand is not overwritten by the next sign-in's claims.
CREATE OR REPLACE FUNCTION app.tg_app_user_manual_department() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.org_unit_source = 'manual' AND OLD.org_unit_source = 'manual'
     AND (NEW.profile ->> 'department') IS DISTINCT FROM (OLD.profile ->> 'department')
     AND NEW.org_unit_id IS NOT DISTINCT FROM OLD.org_unit_id THEN
    NEW.profile := CASE WHEN OLD.profile ? 'department' THEN jsonb_set(NEW.profile, '{department}', OLD.profile -> 'department')
                        ELSE NEW.profile - 'department' END;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER app_user_manual_department BEFORE UPDATE OF profile ON app.app_user
  FOR EACH ROW EXECUTE FUNCTION app.tg_app_user_manual_department();

CREATE TABLE app.directory_sync_run (
  id              uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id       uuid        NOT NULL,
  trigger         text        NOT NULL,
  started_by      uuid,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  status          text        NOT NULL DEFAULT 'running',
  -- {"usersCreated": 1, "usersUpdated": 3, "usersDisabled": 0, "units": 5, "groups": 9, "memberships": 20}
  counts          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  error           text,
  CONSTRAINT directory_sync_run_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT directory_sync_run_trigger_ck CHECK (trigger IN ('schedule', 'manual', 'person_added')),
  CONSTRAINT directory_sync_run_status_ck CHECK (status IN ('running', 'succeeded', 'failed')),
  CONSTRAINT directory_sync_run_finished_ck CHECK ((status = 'running') = (finished_at IS NULL)),
  CONSTRAINT directory_sync_run_error_ck CHECK (error IS NULL OR length(error) <= 2000),
  CONSTRAINT directory_sync_run_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT directory_sync_run_by_fk FOREIGN KEY (tenant_id, started_by) REFERENCES app.app_user (tenant_id, id) ON DELETE SET NULL (started_by)
);
CREATE INDEX directory_sync_run_at_idx ON app.directory_sync_run (tenant_id, started_at DESC);

CREATE TABLE app.access_review (
  id           uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id    uuid        NOT NULL,
  user_id      uuid        NOT NULL,
  reviewer_id  uuid        NOT NULL,
  decision     text        NOT NULL,
  note         text        NOT NULL DEFAULT '',
  -- What the person could do when it was reviewed: groups, roles, Studio roles.
  snapshot     jsonb       NOT NULL DEFAULT '{}'::jsonb,
  reviewed_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT access_review_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT access_review_decision_ck CHECK (decision IN ('keep', 'changed')),
  CONSTRAINT access_review_note_ck CHECK (length(note) <= 1000),
  CONSTRAINT access_review_self_ck CHECK (reviewer_id <> user_id),
  CONSTRAINT access_review_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT access_review_reviewer_fk FOREIGN KEY (tenant_id, reviewer_id) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX access_review_user_idx ON app.access_review (tenant_id, user_id, reviewed_at DESC);
CREATE TRIGGER access_review_no_update BEFORE UPDATE OR DELETE ON app.access_review
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_immutable();

-- Head of the requester's department; when the requester heads it (or it has no head),
-- the head of the unit above, and so on up the tree. NULL when nobody qualifies.
CREATE OR REPLACE FUNCTION app.department_head_of(p_tenant uuid, p_user uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  WITH RECURSIVE up AS (
    SELECT o.id, o.parent_id, o.head_user_id, 1 AS depth
      FROM app.app_user u JOIN app.org_unit o ON o.tenant_id = u.tenant_id AND o.id = u.org_unit_id
     WHERE u.tenant_id = p_tenant AND u.id = p_user AND o.active
    UNION ALL
    SELECT o.id, o.parent_id, o.head_user_id, up.depth + 1
      FROM app.org_unit o JOIN up ON o.tenant_id = p_tenant AND o.id = up.parent_id
     WHERE up.depth < 50 AND o.active)
  SELECT up.head_user_id FROM up
    JOIN app.app_user h ON h.tenant_id = p_tenant AND h.id = up.head_user_id AND h.active
   WHERE up.head_user_id <> p_user
   ORDER BY up.depth LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION app.department_head_of(uuid, uuid) TO app_rw, app_worker, app_ro;

-- Where the tenant's directory is read (Microsoft Graph: https://graph.microsoft.com/v1.0). NULL = no
-- directory sync; people then come only from sign-in. Credentials are not stored here: the portal's
-- multi-tenant app registration gets a token from the IdP's token endpoint (client credentials).
ALTER TABLE app.tenant_idp
  ADD COLUMN directory_url text,
  ADD CONSTRAINT tenant_idp_directory_url_ck CHECK (directory_url IS NULL OR directory_url ~ '^https://');

-- Tenants whose directory the worker syncs, the IdP to get a token from, and the company new people join.
CREATE OR REPLACE FUNCTION app.directory_sources(p_tenant uuid DEFAULT NULL)
RETURNS TABLE (tenant_id uuid, issuer text, directory_url text, company_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT DISTINCT ON (i.tenant_id) i.tenant_id, i.issuer, i.directory_url, i.jit_company_id
    FROM app.tenant_idp i JOIN app.tenant t ON t.id = i.tenant_id
   WHERE i.active AND i.directory_url IS NOT NULL AND t.status = 'active'
     AND (p_tenant IS NULL OR i.tenant_id = p_tenant)
   ORDER BY i.tenant_id, i.created_at;
$$;
REVOKE ALL ON FUNCTION app.directory_sources(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.directory_sources(uuid) TO app_worker, app_rw;

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.ctx_is_people_admin() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  SELECT app.ctx_has_role('studio.admin') AND app.studio_has_role('admin', NULL, NULL);
$$;
GRANT EXECUTE ON FUNCTION app.ctx_is_people_admin() TO app_rw, app_worker, app_ro;
-- The profile CHECK runs as the writer: people admins (app_rw) and the directory sync (app_worker) write profiles now.
GRANT EXECUTE ON FUNCTION app.is_valid_profile(jsonb) TO app_rw, app_worker;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['org_unit', 'directory_sync_run', 'access_review'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant()))
                     WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$, t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_worker', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON app.%I TO app_worker', t);
  END LOOP;
END
$$;
-- Departments are readable by everyone in the tenant (pickers, approvals); people admins change them.
CREATE POLICY org_unit_read ON app.org_unit FOR SELECT TO app_rw, app_ro USING (true);
CREATE POLICY org_unit_admin ON app.org_unit FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()));
GRANT SELECT ON app.org_unit TO app_rw, app_ro;
GRANT INSERT, UPDATE, DELETE ON app.org_unit TO app_rw;
-- Sync history and reviews: people admins (and Studio auditors for reviews) read; admins write.
CREATE POLICY directory_sync_run_admin ON app.directory_sync_run FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()));
CREATE POLICY directory_sync_run_read ON app.directory_sync_run FOR SELECT TO app_ro USING (true);
GRANT SELECT, INSERT, UPDATE ON app.directory_sync_run TO app_rw;
GRANT SELECT ON app.directory_sync_run TO app_ro;
CREATE POLICY access_review_admin ON app.access_review FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin()) OR (SELECT app.ctx_has_role('studio.auditor')))
  WITH CHECK ((SELECT app.ctx_is_people_admin()) AND reviewer_id = (SELECT app.ctx_user()));
CREATE POLICY access_review_read ON app.access_review FOR SELECT TO app_ro USING (true);
GRANT SELECT, INSERT ON app.access_review TO app_rw;
GRANT SELECT ON app.access_review TO app_ro;

-- People admins: correct department and manager, disable and enable (adding someone runs the
-- directory sync for that person, as app_worker).
CREATE POLICY app_user_people_admin_update ON app.app_user FOR UPDATE TO app_rw
  USING ((SELECT app.ctx_is_people_admin()) AND NOT is_system)
  WITH CHECK ((SELECT app.ctx_is_people_admin()) AND NOT is_system);
GRANT UPDATE (email, display_name, manager_id, manager_source, org_unit_id, org_unit_source, profile, directory_synced_at,
              active, disabled_at, disabled_by, disabled_reason)
  ON app.app_user TO app_rw;
-- Groups made in the portal (no directory id) and their members; role grants to anyone.
CREATE POLICY app_group_people_admin ON app.app_group FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin()) AND external_id IS NULL)
  WITH CHECK ((SELECT app.ctx_is_people_admin()) AND external_id IS NULL);
GRANT INSERT (tenant_id, name), UPDATE (name, active) ON app.app_group TO app_rw;
CREATE POLICY app_group_member_people_admin ON app.app_group_member FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()));
GRANT INSERT, UPDATE, DELETE ON app.app_group_member TO app_rw;
CREATE POLICY app_role_grant_people_admin ON app.app_role_grant FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()));
GRANT INSERT, DELETE ON app.app_role_grant TO app_rw;

-- Down Migration
REVOKE EXECUTE ON FUNCTION app.is_valid_profile(jsonb) FROM app_rw, app_worker;
REVOKE INSERT, DELETE ON app.app_role_grant FROM app_rw;
DROP POLICY IF EXISTS app_role_grant_people_admin ON app.app_role_grant;
REVOKE INSERT, UPDATE, DELETE ON app.app_group_member FROM app_rw;
DROP POLICY IF EXISTS app_group_member_people_admin ON app.app_group_member;
REVOKE INSERT (tenant_id, name), UPDATE (name, active) ON app.app_group FROM app_rw;
DROP POLICY IF EXISTS app_group_people_admin ON app.app_group;
REVOKE UPDATE (email, display_name, manager_id, manager_source, org_unit_id, org_unit_source, profile, directory_synced_at,
               active, disabled_at, disabled_by, disabled_reason) ON app.app_user FROM app_rw;
DROP POLICY IF EXISTS app_user_people_admin_update ON app.app_user;
DROP TABLE IF EXISTS app.access_review;
DROP TABLE IF EXISTS app.directory_sync_run;
DROP FUNCTION IF EXISTS app.department_head_of(uuid, uuid);
DROP FUNCTION IF EXISTS app.directory_sources(uuid);
ALTER TABLE app.tenant_idp DROP CONSTRAINT IF EXISTS tenant_idp_directory_url_ck, DROP COLUMN IF EXISTS directory_url;
DROP TRIGGER IF EXISTS app_user_manual_department ON app.app_user;
DROP FUNCTION IF EXISTS app.tg_app_user_manual_department();
DROP INDEX IF EXISTS app.app_user_manager_idx;
DROP INDEX IF EXISTS app.app_user_org_unit_idx;
ALTER TABLE app.app_user
  DROP CONSTRAINT IF EXISTS app_user_disabled_reason_ck,
  DROP CONSTRAINT IF EXISTS app_user_disabled_ck,
  DROP CONSTRAINT IF EXISTS app_user_manager_source_ck,
  DROP CONSTRAINT IF EXISTS app_user_org_unit_source_ck,
  DROP CONSTRAINT IF EXISTS app_user_disabled_by_fk,
  DROP CONSTRAINT IF EXISTS app_user_org_unit_fk,
  DROP COLUMN IF EXISTS disabled_reason,
  DROP COLUMN IF EXISTS disabled_by,
  DROP COLUMN IF EXISTS disabled_at,
  DROP COLUMN IF EXISTS directory_synced_at,
  DROP COLUMN IF EXISTS manager_source,
  DROP COLUMN IF EXISTS org_unit_source,
  DROP COLUMN IF EXISTS org_unit_id;
DROP TABLE IF EXISTS app.org_unit;
DROP FUNCTION IF EXISTS app.tg_org_unit_no_cycle();
DROP FUNCTION IF EXISTS app.ctx_is_people_admin();
