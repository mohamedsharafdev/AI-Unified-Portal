-- Up Migration
-- Profile fields of the organisation's own (plan P8): beside the built-in ones (employee number,
-- department, branch, job title), people admins add fields (mobile, cost centre, grade...) and
-- say where each comes from: a directory attribute (mobilePhone, employeeType,
-- onPremisesExtensionAttributes.extensionAttribute1...) kept by the directory sync, or kept by hand
-- in the portal. Values live in app_user.profile_extra; forms pre-fill from them
-- (requester.custom.<key>).
SET LOCAL lock_timeout = '5s';

CREATE TABLE app.profile_field (
  id          uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id   uuid        NOT NULL,
  key         text        NOT NULL,
  label       text        NOT NULL,
  label_ar    text,
  -- A Graph user attribute, or one level down (onPremisesExtensionAttributes.extensionAttribute3).
  source      text,
  -- directory: the sync always sets it; admin: set here, the directory only fills it when empty.
  edit        text        NOT NULL DEFAULT 'directory',
  active      boolean     NOT NULL DEFAULT true,
  position    smallint    NOT NULL DEFAULT 0,
  version     integer     NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profile_field_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT profile_field_key_uk UNIQUE (tenant_id, key),
  CONSTRAINT profile_field_key_ck CHECK (key ~ '^[a-z][a-zA-Z0-9]{1,39}$'
    AND key NOT IN ('displayName', 'email', 'employeeId', 'department', 'branch', 'jobTitle')),
  CONSTRAINT profile_field_label_ck CHECK (length(btrim(label)) BETWEEN 1 AND 100 AND (label_ar IS NULL OR length(btrim(label_ar)) BETWEEN 1 AND 100)),
  CONSTRAINT profile_field_source_ck CHECK (source IS NULL OR source ~ '^[A-Za-z][A-Za-z0-9_]{0,63}(\.[A-Za-z][A-Za-z0-9_]{0,63})?$'),
  CONSTRAINT profile_field_edit_ck CHECK (edit IN ('directory', 'admin') AND (edit = 'admin' OR source IS NOT NULL)),
  CONSTRAINT profile_field_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);
ALTER TABLE app.profile_field ENABLE ROW LEVEL SECURITY;
CREATE POLICY profile_field_tenant_isolation ON app.profile_field AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY profile_field_read ON app.profile_field FOR SELECT TO app_rw, app_ro, app_worker USING (true);
CREATE POLICY profile_field_admin ON app.profile_field FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()));
GRANT SELECT, INSERT, UPDATE ON app.profile_field TO app_rw;
GRANT SELECT ON app.profile_field TO app_ro, app_worker;
CREATE TRIGGER profile_field_audit AFTER INSERT OR UPDATE OR DELETE ON app.profile_field
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

ALTER TABLE app.app_user ADD COLUMN profile_extra jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE FUNCTION app.is_valid_profile_extra(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_typeof(p) = 'object'
     AND (SELECT count(*) FROM jsonb_each(p)) <= 60
     AND NOT EXISTS (SELECT 1 FROM jsonb_each(p) AS e(k, v)
                      WHERE k !~ '^[a-z][a-zA-Z0-9]{1,39}$' OR jsonb_typeof(v) <> 'string' OR length(v #>> '{}') > 500);
$$;
GRANT EXECUTE ON FUNCTION app.is_valid_profile_extra(jsonb) TO app_rw, app_worker;
ALTER TABLE app.app_user ADD CONSTRAINT app_user_profile_extra_ck CHECK (app.is_valid_profile_extra(profile_extra));
GRANT UPDATE (profile_extra) ON app.app_user TO app_rw, app_worker;

-- The fields the Form Designer offers as pre-fill sources (read by any Studio user).
CREATE FUNCTION app.profile_field_sources(p_tenant uuid) RETURNS TABLE (key text, label text, label_ar text)
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  SELECT f.key, f.label, f.label_ar FROM app.profile_field f WHERE f.tenant_id = p_tenant AND f.active ORDER BY f.position, f.label;
$$;
GRANT EXECUTE ON FUNCTION app.profile_field_sources(uuid) TO app_rw, app_ro;

-- Down Migration
DROP FUNCTION IF EXISTS app.profile_field_sources(uuid);
REVOKE UPDATE (profile_extra) ON app.app_user FROM app_rw, app_worker;
ALTER TABLE app.app_user DROP CONSTRAINT IF EXISTS app_user_profile_extra_ck;
DROP FUNCTION IF EXISTS app.is_valid_profile_extra(jsonb);
ALTER TABLE app.app_user DROP COLUMN IF EXISTS profile_extra;
DROP TABLE IF EXISTS app.profile_field;
