-- Up Migration
-- Attachment service: metadata only. Files live in object storage, are
-- virus-scanned before anyone can download them, and are served through
-- short-lived signed links.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.attachment (
  id             uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id      uuid        NOT NULL,
  task_id        uuid        NOT NULL,
  file_name      text        NOT NULL,
  content_type   text        NOT NULL,
  size_bytes     bigint      NOT NULL,
  sha256         text        NOT NULL,
  storage_key    text        NOT NULL,
  status         text        NOT NULL DEFAULT 'awaiting_upload',
  uploaded_by    uuid        NOT NULL,
  -- NULL until the scanner has a verdict.
  scanned_at     timestamptz,
  -- NULL unless infected or scan error.
  scan_detail    text,
  -- NULL unless soft-deleted.
  deleted_at     timestamptz,
  version        integer     NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attachment_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT attachment_storage_key_uk UNIQUE (storage_key),
  CONSTRAINT attachment_status_ck CHECK (status IN ('awaiting_upload', 'scanning', 'clean', 'infected', 'scan_error')),
  CONSTRAINT attachment_scanned_ck CHECK ((status IN ('clean', 'infected', 'scan_error')) = (scanned_at IS NOT NULL)),
  CONSTRAINT attachment_size_ck CHECK (size_bytes BETWEEN 1 AND 104857600),
  CONSTRAINT attachment_sha_ck CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT attachment_name_ck CHECK (length(file_name) BETWEEN 1 AND 255 AND file_name !~ '[/\\]' AND file_name !~ '[[:cntrl:]]'),
  CONSTRAINT attachment_type_ck CHECK (content_type ~ '^[a-z]+/[a-z0-9.+-]+$'),
  CONSTRAINT attachment_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT attachment_uploaded_by_fk FOREIGN KEY (tenant_id, uploaded_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX attachment_task_idx ON app.attachment (tenant_id, task_id, created_at) WHERE deleted_at IS NULL;

CREATE TRIGGER attachment_timestamps BEFORE INSERT OR UPDATE ON app.attachment
  FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
CREATE TRIGGER attachment_version BEFORE UPDATE ON app.attachment
  FOR EACH ROW EXECUTE FUNCTION app.tg_version();
CREATE TRIGGER attachment_keys_immutable BEFORE UPDATE ON app.attachment
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('id', 'tenant_id', 'task_id', 'storage_key', 'sha256', 'size_bytes', 'uploaded_by');
CREATE TRIGGER attachment_audit AFTER INSERT OR UPDATE OR DELETE ON app.attachment
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

-- Only the scanner may set a verdict.
CREATE OR REPLACE FUNCTION app.tg_attachment_verdict() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('clean', 'infected', 'scan_error')
     AND current_user <> 'app_worker' THEN
    RAISE EXCEPTION 'only the scanner sets a scan verdict' USING ERRCODE = '42501';
  END IF;
  IF OLD.status IN ('clean', 'infected') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'scan verdict is final' USING ERRCODE = '23514', CONSTRAINT = 'attachment_verdict_final';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER attachment_verdict BEFORE UPDATE ON app.attachment
  FOR EACH ROW EXECUTE FUNCTION app.tg_attachment_verdict();

ALTER TABLE app.attachment ENABLE ROW LEVEL SECURITY;
CREATE POLICY attachment_tenant_isolation ON app.attachment AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY attachment_follows_task ON app.attachment FOR ALL TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = attachment.tenant_id AND t.id = attachment.task_id))
  WITH CHECK (uploaded_by = (SELECT app.ctx_user())
              AND EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = attachment.tenant_id AND t.id = attachment.task_id));
CREATE POLICY attachment_worker_all ON app.attachment FOR ALL TO app_worker USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON app.attachment TO app_rw;
GRANT SELECT ON app.attachment TO app_ro;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.attachment TO app_worker;

-- Down Migration
DROP TABLE IF EXISTS app.attachment;
DROP FUNCTION IF EXISTS app.tg_attachment_verdict();
