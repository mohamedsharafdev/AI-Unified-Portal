-- Up Migration
-- Employee photos from the directory (Entra ID / Microsoft Graph, 96x96). The worker
-- fetches them during directory sync; a row with no bytes means "the directory has
-- no photo", so the worker does not ask again until the row is a week old.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.user_photo (
  tenant_id     uuid        NOT NULL,
  user_id       uuid        NOT NULL,
  content_type  text,
  bytes         bytea,
  fetched_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_photo_pkey PRIMARY KEY (tenant_id, user_id),
  CONSTRAINT user_photo_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT user_photo_type_ck CHECK (content_type IS NULL OR content_type IN ('image/jpeg', 'image/png')),
  CONSTRAINT user_photo_size_ck CHECK (bytes IS NULL OR octet_length(bytes) <= 102400),
  CONSTRAINT user_photo_both_ck CHECK ((bytes IS NULL) = (content_type IS NULL))
);

ALTER TABLE app.user_photo ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_photo_tenant_isolation ON app.user_photo AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
-- Everyone in the tenant sees colleagues' photos, as in Outlook and Teams; only the worker writes them.
CREATE POLICY user_photo_read ON app.user_photo FOR SELECT TO app_rw, app_ro, app_worker USING (true);
CREATE POLICY user_photo_worker ON app.user_photo FOR ALL TO app_worker USING (true) WITH CHECK (true);
GRANT SELECT ON app.user_photo TO app_rw, app_ro;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.user_photo TO app_worker;

-- Down Migration
DROP TABLE IF EXISTS app.user_photo;
