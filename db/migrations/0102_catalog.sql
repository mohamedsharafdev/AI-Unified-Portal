-- Up Migration
-- Service catalog and form definitions. Definitions are versioned JSON; a
-- published version is frozen and running requests keep the version they
-- started with. Stable ids (code) let definitions move between environments.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.form_definition (
  id          uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id   uuid        NOT NULL,
  code        text        NOT NULL,
  name        text        NOT NULL,
  active      boolean     NOT NULL DEFAULT true,
  version     integer     NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT form_definition_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT form_definition_code_uk UNIQUE (tenant_id, code),
  CONSTRAINT form_definition_code_ck CHECK (code ~ '^[a-z][a-z0-9_.-]{1,99}$'),
  CONSTRAINT form_definition_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT
);

CREATE TABLE app.form_version (
  id           uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id    uuid        NOT NULL,
  form_id      uuid        NOT NULL,
  version_no   integer     NOT NULL,
  status       text        NOT NULL DEFAULT 'draft',
  schema       jsonb       NOT NULL,
  -- Set when status becomes published / retired; NULL before.
  published_at timestamptz,
  published_by uuid,
  retired_at   timestamptz,
  created_by   uuid        NOT NULL,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT form_version_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT form_version_no_uk UNIQUE (tenant_id, form_id, version_no),
  CONSTRAINT form_version_no_ck CHECK (version_no >= 1),
  CONSTRAINT form_version_status_ck CHECK (status IN ('draft', 'published', 'retired')),
  CONSTRAINT form_version_schema_ck CHECK (jsonb_typeof(schema) = 'object' AND jsonb_typeof(schema -> 'fields') = 'array'),
  CONSTRAINT form_version_published_ck CHECK ((status = 'draft') = (published_at IS NULL) AND (published_at IS NULL) = (published_by IS NULL)),
  CONSTRAINT form_version_maker_checker_ck CHECK (published_by IS NULL OR published_by <> created_by),
  CONSTRAINT form_version_form_fk FOREIGN KEY (tenant_id, form_id) REFERENCES app.form_definition (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT form_version_created_by_fk FOREIGN KEY (tenant_id, created_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT form_version_published_by_fk FOREIGN KEY (tenant_id, published_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE app.service (
  id              uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id       uuid        NOT NULL,
  code            text        NOT NULL,
  sys_class_name  text        NOT NULL,
  active          boolean     NOT NULL DEFAULT true,
  version         integer     NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT service_code_uk UNIQUE (tenant_id, code),
  CONSTRAINT service_code_ck CHECK (code ~ '^[a-z][a-z0-9_.-]{1,99}$'),
  CONSTRAINT service_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT service_class_fk FOREIGN KEY (sys_class_name) REFERENCES app.class_registry (sys_class_name) ON DELETE RESTRICT
);

CREATE TABLE app.service_version (
  id               uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id        uuid        NOT NULL,
  service_id       uuid        NOT NULL,
  version_no       integer     NOT NULL,
  status           text        NOT NULL DEFAULT 'draft',
  name             text        NOT NULL,
  -- Arabic display name; NULL when the service is offered in English only.
  name_ar          text,
  description      text        NOT NULL DEFAULT '',
  category         text        NOT NULL,
  form_version_id  uuid        NOT NULL,
  default_priority smallint    NOT NULL DEFAULT 4,
  published_at     timestamptz,
  published_by     uuid,
  retired_at       timestamptz,
  created_by       uuid        NOT NULL,
  version          integer     NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_version_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT service_version_no_uk UNIQUE (tenant_id, service_id, version_no),
  CONSTRAINT service_version_no_ck CHECK (version_no >= 1),
  CONSTRAINT service_version_status_ck CHECK (status IN ('draft', 'published', 'retired')),
  CONSTRAINT service_version_name_ck CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  CONSTRAINT service_version_published_ck CHECK ((status = 'draft') = (published_at IS NULL) AND (published_at IS NULL) = (published_by IS NULL)),
  CONSTRAINT service_version_maker_checker_ck CHECK (published_by IS NULL OR published_by <> created_by),
  CONSTRAINT service_version_service_fk FOREIGN KEY (tenant_id, service_id) REFERENCES app.service (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT service_version_form_fk FOREIGN KEY (tenant_id, form_version_id) REFERENCES app.form_version (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT service_version_priority_fk FOREIGN KEY (default_priority) REFERENCES app.task_priority (code) ON DELETE RESTRICT,
  CONSTRAINT service_version_created_by_fk FOREIGN KEY (tenant_id, created_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT service_version_published_by_fk FOREIGN KEY (tenant_id, published_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
-- Catalog listing: latest published version per service.
CREATE INDEX service_version_published_idx ON app.service_version (tenant_id, service_id, version_no DESC)
  WHERE status = 'published';
-- Catalog search by name (services are few per tenant; trigram handles typos and partial words).
CREATE INDEX service_version_name_trgm_idx ON app.service_version USING gin (name gin_trgm_ops) WHERE status = 'published';

-- Who sees a service in the portal. Exactly one target per row.
CREATE TABLE app.service_audience (
  id          uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id   uuid        NOT NULL,
  service_id  uuid        NOT NULL,
  kind        text        NOT NULL,
  -- Exactly the column matching kind is set (CHECK below); the others are NULL.
  group_id    uuid,
  role        text,
  company_id  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_audience_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT service_audience_kind_ck CHECK (
       (kind = 'everyone' AND group_id IS NULL AND role IS NULL AND company_id IS NULL)
    OR (kind = 'group'    AND group_id IS NOT NULL AND role IS NULL AND company_id IS NULL)
    OR (kind = 'role'     AND role IS NOT NULL AND group_id IS NULL AND company_id IS NULL)
    OR (kind = 'company'  AND company_id IS NOT NULL AND group_id IS NULL AND role IS NULL)),
  CONSTRAINT service_audience_uk UNIQUE NULLS NOT DISTINCT (tenant_id, service_id, kind, group_id, role, company_id),
  CONSTRAINT service_audience_service_fk FOREIGN KEY (tenant_id, service_id) REFERENCES app.service (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT service_audience_group_fk FOREIGN KEY (tenant_id, group_id) REFERENCES app.app_group (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT service_audience_company_fk FOREIGN KEY (tenant_id, company_id) REFERENCES app.company (tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['form_definition', 'form_version', 'service', 'service_version'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps()', t || '_timestamps', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_version()', t || '_version', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_audit(''tenant_id'', ''id'')', t || '_audit', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['form_version', 'service_version'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_definition_version_guard()', t || '_frozen', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['form_definition', 'form_version', 'service', 'service_version', 'service_audience'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                   t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO app_rw, app_worker, app_ro USING (true)', t || '_read', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw
                     USING ((SELECT app.ctx_has_role('platform.catalog_admin')))
                     WITH CHECK ((SELECT app.ctx_has_role('platform.catalog_admin')))$p$, t || '_admin_write', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_import', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_rw, app_worker, app_ro', t);
    EXECUTE format('GRANT INSERT, UPDATE, DELETE ON app.%I TO app_rw, app_worker', t);
  END LOOP;
END
$$;
CREATE TRIGGER service_audience_audit AFTER INSERT OR UPDATE OR DELETE ON app.service_audience
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

-- Down Migration
DROP TABLE IF EXISTS app.service_audience;
DROP TABLE IF EXISTS app.service_version;
DROP TABLE IF EXISTS app.service;
DROP TABLE IF EXISTS app.form_version;
DROP TABLE IF EXISTS app.form_definition;
