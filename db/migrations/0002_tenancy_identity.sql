-- Up Migration
-- Tenancy and the identity cache. SaaS model: one shared schema, tenant_id on
-- every tenant-owned row, RLS keyed on app.tenant_id. company_id is a
-- sub-division inside a tenant (legal entity or business unit).
--
-- Every child table references (tenant_id, id) instead of id alone, so a row can
-- never point at another tenant's row even if application code is wrong.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.tenant (
  id          uuid        NOT NULL DEFAULT app.uuid_v7(),
  slug        text        NOT NULL,
  name        text        NOT NULL,
  status      text        NOT NULL DEFAULT 'active',
  version     integer     NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_pkey PRIMARY KEY (id),
  CONSTRAINT tenant_slug_uk UNIQUE (slug),
  CONSTRAINT tenant_slug_ck CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  CONSTRAINT tenant_name_ck CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  CONSTRAINT tenant_status_ck CHECK (status IN ('active', 'suspended', 'offboarding'))
);

CREATE TABLE app.company (
  id          uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id   uuid        NOT NULL,
  code        text        NOT NULL,
  name        text        NOT NULL,
  active      boolean     NOT NULL DEFAULT true,
  version     integer     NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT company_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT company_code_uk UNIQUE (tenant_id, code),
  CONSTRAINT company_code_ck CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
  CONSTRAINT company_name_ck CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  CONSTRAINT company_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);

-- Users are provisioned by SCIM or just-in-time at SSO login. external_id is
-- the IdP subject (oid for Entra ID). is_system marks worker identities.
CREATE TABLE app.app_user (
  id            uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id     uuid        NOT NULL,
  external_id   text        NOT NULL,
  email         text        NOT NULL,
  display_name  text        NOT NULL,
  active        boolean     NOT NULL DEFAULT true,
  is_system     boolean     NOT NULL DEFAULT false,
  version       integer     NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_user_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT app_user_external_uk UNIQUE (tenant_id, external_id),
  CONSTRAINT app_user_email_ck CHECK (email = lower(email) AND email LIKE '%_@_%'),
  CONSTRAINT app_user_display_name_ck CHECK (length(btrim(display_name)) BETWEEN 1 AND 200),
  CONSTRAINT app_user_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);
CREATE INDEX app_user_email_idx ON app.app_user (tenant_id, email);

-- Groups. external_id is NULL for groups created inside the platform and set
-- for groups synced from the IdP.
CREATE TABLE app.app_group (
  id           uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id    uuid        NOT NULL,
  external_id  text,
  name         text        NOT NULL,
  active       boolean     NOT NULL DEFAULT true,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_group_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT app_group_external_uk UNIQUE (tenant_id, external_id),
  CONSTRAINT app_group_name_uk UNIQUE (tenant_id, name),
  CONSTRAINT app_group_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant', 'company', 'app_user', 'app_group'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps()', t || '_timestamps', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_version()', t || '_version', t);
  END LOOP;
END
$$;
CREATE TRIGGER company_keys_immutable BEFORE UPDATE ON app.company
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id');
CREATE TRIGGER app_user_keys_immutable BEFORE UPDATE ON app.app_user
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id', 'external_id');
CREATE TRIGGER app_group_keys_immutable BEFORE UPDATE ON app.app_group
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id');

-- RLS. Tenant isolation is RESTRICTIVE so no permissive policy added later can
-- widen it across tenants.
ALTER TABLE app.tenant ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON app.tenant FOR SELECT TO app_rw, app_worker, app_ro
  USING (id = (SELECT app.ctx_tenant()));

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company', 'app_user', 'app_group'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant()))
                     WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$, t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO app_rw, app_worker, app_ro USING (true)', t || '_read', t);
    -- Identity rows are written by the provisioning worker (SCIM / group sync) only.
    EXECUTE format('CREATE POLICY %I ON app.%I FOR INSERT TO app_worker WITH CHECK (true)', t || '_provision_insert', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR UPDATE TO app_worker USING (true) WITH CHECK (true)', t || '_provision_update', t);
  END LOOP;
END
$$;

GRANT SELECT ON app.tenant, app.company, app.app_user, app.app_group TO app_rw, app_worker, app_ro;
GRANT INSERT, UPDATE ON app.company, app.app_user, app.app_group TO app_worker;

-- Down Migration
DROP TABLE IF EXISTS app.app_group;
DROP TABLE IF EXISTS app.app_user;
DROP TABLE IF EXISTS app.company;
DROP TABLE IF EXISTS app.tenant;
