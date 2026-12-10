-- Up Migration
-- Documents (shared platform area, usable by every module): Word templates per service,
-- people's signatures, department stamps, and the documents generated when a request is approved.
--
--   document_blob              file bytes (Word templates, signature and stamp images, generated
--                              documents); immutable, never audited (the rows that point at them are)
--   user_signature             a person's signature, one per language (ar, en), linked to app_user
--   org_unit_stamp             a department's stamp, linked to org_unit
--   document_template          a Word document a service produces (name in both languages)
--   document_template_version  the uploaded .docx, its placeholders and how each is filled (mapping),
--                              language, signature table and stamps; draft -> published (by another
--                              person) -> retired. Published versions are frozen.
--   generated_document         one per request and template version, made when the request is
--                              approved; records the signers it printed
--
-- Every row but the bytes is audited (tg_audit); downloads of generated documents are read-audited.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.document_blob (
  id            uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id     uuid        NOT NULL,
  content_type  text        NOT NULL,
  sha256        text        NOT NULL,
  size_bytes    integer     NOT NULL,
  data          bytea       NOT NULL,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_blob_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT document_blob_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE CASCADE,
  CONSTRAINT document_blob_type_ck CHECK (content_type IN (
    'image/png', 'image/jpeg', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  CONSTRAINT document_blob_sha_ck CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- 10 MB: a generated document with a few signature images stays well below.
  CONSTRAINT document_blob_size_ck CHECK (size_bytes = octet_length(data) AND size_bytes BETWEEN 1 AND 10485760)
);
CREATE TRIGGER document_blob_immutable BEFORE UPDATE ON app.document_blob
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id', 'content_type', 'sha256', 'size_bytes', 'data', 'created_by', 'created_at');

CREATE TABLE app.user_signature (
  tenant_id   uuid        NOT NULL,
  user_id     uuid        NOT NULL,
  locale      text        NOT NULL,
  blob_id     uuid        NOT NULL,
  -- 'drawn' on screen or 'uploaded' as an image.
  source      text        NOT NULL,
  updated_by  uuid        NOT NULL,
  version     integer     NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_signature_pkey PRIMARY KEY (tenant_id, user_id, locale),
  CONSTRAINT user_signature_locale_ck CHECK (locale IN ('ar', 'en')),
  CONSTRAINT user_signature_source_ck CHECK (source IN ('drawn', 'uploaded')),
  CONSTRAINT user_signature_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT user_signature_blob_fk FOREIGN KEY (tenant_id, blob_id) REFERENCES app.document_blob (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX user_signature_blob_idx ON app.user_signature (tenant_id, blob_id);

CREATE TABLE app.org_unit_stamp (
  tenant_id    uuid        NOT NULL,
  org_unit_id  uuid        NOT NULL,
  blob_id      uuid        NOT NULL,
  -- 'generated' from the department's name in the Studio, or 'uploaded' (a scanned stamp).
  source       text        NOT NULL,
  updated_by   uuid        NOT NULL,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_unit_stamp_pkey PRIMARY KEY (tenant_id, org_unit_id),
  CONSTRAINT org_unit_stamp_source_ck CHECK (source IN ('generated', 'uploaded')),
  CONSTRAINT org_unit_stamp_unit_fk FOREIGN KEY (tenant_id, org_unit_id) REFERENCES app.org_unit (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT org_unit_stamp_blob_fk FOREIGN KEY (tenant_id, blob_id) REFERENCES app.document_blob (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX org_unit_stamp_blob_idx ON app.org_unit_stamp (tenant_id, blob_id);

CREATE TABLE app.document_template (
  id          uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id   uuid        NOT NULL,
  service_id  uuid        NOT NULL,
  name        text        NOT NULL,
  name_ar     text,
  -- The language a new version starts in (each version keeps its own).
  locale      text        NOT NULL DEFAULT 'ar',
  -- false: no new documents (published versions stay for the documents already made).
  active      boolean     NOT NULL DEFAULT true,
  created_by  uuid        NOT NULL,
  version     integer     NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_template_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT document_template_name_ck CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  CONSTRAINT document_template_locale_ck CHECK (locale IN ('ar', 'en')),
  CONSTRAINT document_template_name_ar_ck CHECK (name_ar IS NULL OR length(btrim(name_ar)) BETWEEN 1 AND 120),
  CONSTRAINT document_template_service_fk FOREIGN KEY (tenant_id, service_id) REFERENCES app.service (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT document_template_created_by_fk FOREIGN KEY (tenant_id, created_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX document_template_service_idx ON app.document_template (tenant_id, service_id);

CREATE TABLE app.document_template_version (
  id               uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id        uuid        NOT NULL,
  template_id      uuid        NOT NULL,
  version_no       integer     NOT NULL,
  status           text        NOT NULL DEFAULT 'draft',
  locale           text        NOT NULL,
  file_name        text        NOT NULL,
  blob_id          uuid        NOT NULL,
  -- Placeholders found in the file ({{name}}), in order of first appearance.
  placeholders     text[]      NOT NULL DEFAULT '{}',
  -- {"placeholder": "field:<key>" | "request.number" | "requester.name" | ... }
  mapping          jsonb       NOT NULL DEFAULT '{}'::jsonb,
  signature_table  boolean     NOT NULL DEFAULT true,
  stamps           boolean     NOT NULL DEFAULT true,
  created_by       uuid        NOT NULL,
  published_by     uuid,
  published_at     timestamptz,
  version          integer     NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_template_version_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT document_template_version_no_uk UNIQUE (tenant_id, template_id, version_no),
  CONSTRAINT document_template_version_status_ck CHECK (status IN ('draft', 'published', 'retired')),
  CONSTRAINT document_template_version_locale_ck CHECK (locale IN ('ar', 'en')),
  CONSTRAINT document_template_version_file_ck CHECK (length(file_name) BETWEEN 1 AND 255 AND file_name !~ '[/\\[:cntrl:]]'),
  CONSTRAINT document_template_version_mapping_ck CHECK (jsonb_typeof(mapping) = 'object'),
  CONSTRAINT document_template_version_published_ck CHECK ((status = 'draft') = (published_by IS NULL) AND (published_by IS NULL) = (published_at IS NULL)),
  -- Maker-checker, as for every other definition.
  CONSTRAINT document_template_version_maker_checker_ck CHECK (published_by IS NULL OR published_by <> created_by),
  CONSTRAINT document_template_version_template_fk FOREIGN KEY (tenant_id, template_id) REFERENCES app.document_template (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT document_template_version_blob_fk FOREIGN KEY (tenant_id, blob_id) REFERENCES app.document_blob (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT document_template_version_created_by_fk FOREIGN KEY (tenant_id, created_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT document_template_version_published_by_fk FOREIGN KEY (tenant_id, published_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
-- One published version per template; one draft at a time.
CREATE UNIQUE INDEX document_template_version_published_uk ON app.document_template_version (tenant_id, template_id) WHERE status = 'published';
CREATE UNIQUE INDEX document_template_version_draft_uk ON app.document_template_version (tenant_id, template_id) WHERE status = 'draft';
CREATE INDEX document_template_version_blob_idx ON app.document_template_version (tenant_id, blob_id);

-- Published and retired versions are frozen: only published -> retired may change.
CREATE OR REPLACE FUNCTION app.tg_document_template_version_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'a published template version cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'document_template_version_frozen';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'draft' THEN RETURN NEW; END IF;
  IF OLD.status = 'published' AND NEW.status = 'retired'
     AND (to_jsonb(NEW) - ARRAY['status', 'version', 'updated_at']) = (to_jsonb(OLD) - ARRAY['status', 'version', 'updated_at']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'a published template version is frozen' USING ERRCODE = '23514', CONSTRAINT = 'document_template_version_frozen';
END
$$;
CREATE TRIGGER document_template_version_frozen BEFORE UPDATE OR DELETE ON app.document_template_version
  FOR EACH ROW EXECUTE FUNCTION app.tg_document_template_version_guard();

CREATE TABLE app.generated_document (
  id                   uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id            uuid        NOT NULL,
  task_id              uuid        NOT NULL,
  template_version_id  uuid        NOT NULL,
  status               text        NOT NULL,
  -- NULL when generation failed.
  blob_id              uuid,
  file_name            text        NOT NULL,
  locale               text        NOT NULL,
  -- [{ "userId", "name", "department", "stage", "onBehalfOf", "signedAt", "signature": bool, "stamp": bool }]
  signers              jsonb       NOT NULL DEFAULT '[]'::jsonb,
  -- Why it failed (empty when ready).
  error                text        NOT NULL DEFAULT '',
  version              integer     NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT generated_document_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT generated_document_once_uk UNIQUE (tenant_id, task_id, template_version_id),
  CONSTRAINT generated_document_status_ck CHECK (status IN ('ready', 'failed')),
  CONSTRAINT generated_document_blob_ck CHECK ((status = 'ready') = (blob_id IS NOT NULL)),
  CONSTRAINT generated_document_locale_ck CHECK (locale IN ('ar', 'en')),
  CONSTRAINT generated_document_signers_ck CHECK (jsonb_typeof(signers) = 'array'),
  CONSTRAINT generated_document_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT generated_document_template_fk FOREIGN KEY (tenant_id, template_version_id) REFERENCES app.document_template_version (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT generated_document_blob_fk FOREIGN KEY (tenant_id, blob_id) REFERENCES app.document_blob (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX generated_document_task_idx ON app.generated_document (tenant_id, task_id);
CREATE INDEX generated_document_blob_idx ON app.generated_document (tenant_id, blob_id) WHERE blob_id IS NOT NULL;

DO $$
DECLARE
  t text;
  k text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_signature', 'org_unit_stamp', 'document_template', 'document_template_version', 'generated_document'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps()', t || '_timestamps', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_version()', t || '_version', t);
    k := CASE t WHEN 'user_signature' THEN $k$'tenant_id', 'user_id', 'locale'$k$
                WHEN 'org_unit_stamp' THEN $k$'tenant_id', 'org_unit_id'$k$
                ELSE $k$'tenant_id', 'id'$k$ END;
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app.tg_audit(%s)', t || '_audit', t, k);
  END LOOP;
END
$$;

-- A replaced or removed signature or stamp takes its image with it (nothing else points at it:
-- generated documents carry their own copy inside the file).
CREATE OR REPLACE FUNCTION app.tg_document_image_cleanup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.blob_id IS DISTINCT FROM OLD.blob_id THEN
    DELETE FROM app.document_blob b
     WHERE b.tenant_id = OLD.tenant_id AND b.id = OLD.blob_id
       AND NOT EXISTS (SELECT 1 FROM app.user_signature s WHERE s.tenant_id = b.tenant_id AND s.blob_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM app.org_unit_stamp s WHERE s.tenant_id = b.tenant_id AND s.blob_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM app.document_template_version v WHERE v.tenant_id = b.tenant_id AND v.blob_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM app.generated_document g WHERE g.tenant_id = b.tenant_id AND g.blob_id = b.id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER user_signature_image_cleanup AFTER UPDATE OR DELETE ON app.user_signature
  FOR EACH ROW EXECUTE FUNCTION app.tg_document_image_cleanup();
CREATE TRIGGER org_unit_stamp_image_cleanup AFTER UPDATE OR DELETE ON app.org_unit_stamp
  FOR EACH ROW EXECUTE FUNCTION app.tg_document_image_cleanup();
CREATE TRIGGER document_template_version_file_cleanup AFTER UPDATE OR DELETE ON app.document_template_version
  FOR EACH ROW EXECUTE FUNCTION app.tg_document_image_cleanup();

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_blob', 'user_signature', 'org_unit_stamp', 'document_template', 'document_template_version', 'generated_document'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                   t || '_tenant_isolation', t);
    -- The worker makes documents: it reads everything and writes documents and their files.
    EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_worker', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_worker, app_ro', t);
  END LOOP;
END
$$;
GRANT INSERT ON app.document_blob, app.generated_document TO app_worker;
GRANT UPDATE ON app.generated_document TO app_worker;

-- A signature is seen and changed by its owner; people admins see and remove it.
CREATE POLICY user_signature_own ON app.user_signature FOR ALL TO app_rw
  USING (user_id = (SELECT app.ctx_user())) WITH CHECK (user_id = (SELECT app.ctx_user()) AND updated_by = (SELECT app.ctx_user()));
CREATE POLICY user_signature_admin_read ON app.user_signature FOR SELECT TO app_rw, app_ro USING ((SELECT app.ctx_is_people_admin()));
CREATE POLICY user_signature_admin_delete ON app.user_signature FOR DELETE TO app_rw USING ((SELECT app.ctx_is_people_admin()));
GRANT SELECT, INSERT, UPDATE, DELETE ON app.user_signature TO app_rw;

-- Stamps: people admins (they keep the departments).
CREATE POLICY org_unit_stamp_admin ON app.org_unit_stamp FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin())) WITH CHECK ((SELECT app.ctx_is_people_admin()));
GRANT SELECT, INSERT, UPDATE, DELETE ON app.org_unit_stamp TO app_rw;

-- Templates: Studio members read; Studio authors write (scope per app and service is checked
-- by the API with app.studio_has_role, as for every Studio action).
CREATE POLICY document_template_read ON app.document_template FOR SELECT TO app_rw, app_ro USING ((SELECT app.ctx_is_studio_member()));
CREATE POLICY document_template_write ON app.document_template FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_studio_author())) WITH CHECK ((SELECT app.ctx_is_studio_author()));
CREATE POLICY document_template_version_read ON app.document_template_version FOR SELECT TO app_rw, app_ro USING ((SELECT app.ctx_is_studio_member()));
CREATE POLICY document_template_version_write ON app.document_template_version FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_studio_author())) WITH CHECK ((SELECT app.ctx_is_studio_author()));
GRANT SELECT, INSERT, UPDATE ON app.document_template TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.document_template_version TO app_rw;

-- Generated documents follow their request: whoever can see the task can see its documents.
CREATE POLICY generated_document_follows_task ON app.generated_document FOR SELECT TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = generated_document.tenant_id AND t.id = generated_document.task_id));
GRANT SELECT ON app.generated_document TO app_rw;

-- File bytes: readable when a row the reader can see points at them; anyone signed in may add
-- (an upload becomes reachable only once a row they may write points at it).
CREATE POLICY document_blob_follows_owner ON app.document_blob FOR SELECT TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.user_signature s WHERE s.tenant_id = document_blob.tenant_id AND s.blob_id = document_blob.id)
      OR EXISTS (SELECT 1 FROM app.org_unit_stamp s WHERE s.tenant_id = document_blob.tenant_id AND s.blob_id = document_blob.id)
      OR EXISTS (SELECT 1 FROM app.document_template_version v WHERE v.tenant_id = document_blob.tenant_id AND v.blob_id = document_blob.id)
      OR EXISTS (SELECT 1 FROM app.generated_document g WHERE g.tenant_id = document_blob.tenant_id AND g.blob_id = document_blob.id)
      OR created_by = (SELECT app.ctx_user()));
CREATE POLICY document_blob_insert ON app.document_blob FOR INSERT TO app_rw WITH CHECK (created_by = (SELECT app.ctx_user()));
GRANT SELECT, INSERT ON app.document_blob TO app_rw;

-- Down Migration
DROP POLICY IF EXISTS document_blob_follows_owner ON app.document_blob;
DROP TABLE IF EXISTS app.generated_document;
DROP TABLE IF EXISTS app.document_template_version;
DROP TABLE IF EXISTS app.document_template;
DROP TABLE IF EXISTS app.org_unit_stamp;
DROP TABLE IF EXISTS app.user_signature;
DROP TABLE IF EXISTS app.document_blob;
DROP FUNCTION IF EXISTS app.tg_document_image_cleanup();
DROP FUNCTION IF EXISTS app.tg_document_template_version_guard();
